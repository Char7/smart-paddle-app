// Unified predictor abstraction for tree-JSON ("trees") and ONNX Runtime Web ("onnx").
// Also provides createOrderedRunner to guarantee strokes execute strictly in arrival order.
(function (root) {
  "use strict";

  function getDeps(opts) {
    var Predict = (opts && opts.Predict) || (typeof require !== "undefined" ? require("./predict.js") : root);
    var Coach = (opts && opts.Coach) || (typeof require !== "undefined" ? require("./coach.js") : root.Coach);
    var Resample = (opts && opts.Resample) || (typeof require !== "undefined" ? require("./resample.js") : root.Resample);
    var ort = (opts && opts.ort) || root.ort || null;
    return { Predict: Predict, Coach: Coach, Resample: Resample, ort: ort };
  }

  function defaultLoadFile(relPath, asType) {
    return fetch(relPath).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status + " loading " + relPath);
      return asType === "buffer" ? r.arrayBuffer() : r.json();
    });
  }

  function clipWin(win, clip, Coach) {
    if (!clip) return win;
    if (Coach && typeof Coach.clipWindow === "function") return Coach.clipWindow(win, clip);
    var a = clip.acc_g, g = clip.gyro_dps;
    return win.map(function (r) {
      var o = new Array(6);
      for (var i = 0; i < 3; i++) {
        o[i] = Math.max(-a, Math.min(a, r[i]));
        o[3 + i] = Math.max(-g, Math.min(g, r[3 + i]));
      }
      return o;
    });
  }

  function flatten2d(rows) {
    var T = rows.length;
    var C = T ? rows[0].length : 0;
    var out = new Float32Array(T * C);
    var idx = 0;
    for (var t = 0; t < T; t++) {
      var r = rows[t];
      for (var c = 0; c < C; c++) out[idx++] = r[c];
    }
    return out;
  }

  // ort loads its .mjs with a dynamic import(): a relative path such as "vendor/ort/" is treated as a bare
  // module specifier and fails in the browser, so it must be an absolute URL (resolved against the page).
  function resolveWasmPaths(p, baseHref) {
    var base = baseHref || (root.location && root.location.href);
    if (!base || typeof URL === "undefined") return p;
    try { return new URL(p, base).href; } catch (e) { return p; }
  }

  function siblingMetaPath(modelPath) {
    var slash = modelPath.lastIndexOf("/");
    return (slash >= 0 ? modelPath.slice(0, slash + 1) : "") + "meta.json";
  }

  function createOrderedRunner(fn) {
    var chain = Promise.resolve();
    var pending = 0;
    return {
      enqueue: function (item) {
        pending++;
        var p = chain.then(function () {
          return fn(item);
        }).finally(function () {
          pending--;
        });
        chain = p.catch(function () { /* keep queue alive after individual errors */ });
        return p;
      },
      pendingCount: function () {
        return pending;
      },
      flush: function () {
        return chain;
      }
    };
  }

  async function createPredictor(config, loadFile, opts) {
    var loader = loadFile || defaultLoadFile;
    var deps = getDeps(opts);
    var kind = config.kind || "trees";

    if (kind === "trees") {
      var model = await loader(config.file, "json");
      var R = model.axis_map || null;
      return {
        name: config.name || model.version || "rf",
        kind: "trees",
        input: config.input || "features46",
        classes: model.classes,
        version: model.version || config.name || "rf",
        axis_map: R,
        calibration: model.calibration || null,
        train_clip: model.train_clip || null,
        proba: async function (win) {
          var clipped = clipWin(win, model.train_clip, deps.Coach);
          return deps.Predict.predictProba(model, clipped, R);
        }
      };
    }

    if (kind === "onnx") {
      var ort = deps.ort;
      if (!ort) throw new Error("ไม่พบ onnxruntime-web (ort) สำหรับโมเดล ONNX");
      if (ort.env && ort.env.wasm) {
        ort.env.wasm.wasmPaths = resolveWasmPaths((opts && opts.wasmPaths) || "vendor/ort/", opts && opts.baseUrl);
        ort.env.wasm.numThreads = 1;
      }
      var metaPath = config.meta || siblingMetaPath(config.file);
      var metaAndBytes = await Promise.all([
        loader(metaPath, "json"),
        loader(config.file, "buffer")
      ]);
      var meta = metaAndBytes[0];
      var bytes = metaAndBytes[1];
      var session = await ort.InferenceSession.create(
        bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes,
        { executionProviders: ["wasm"] }
      );
      var inputKind = config.input || meta.input;
      var inputName = (session.inputNames && session.inputNames[0]) || "float_input";
      var outputName = meta.onnx_output || "probabilities";
      var axisMap = meta.axis_map || null;

      return {
        name: config.name || meta.name || "onnx",
        kind: "onnx",
        input: inputKind,
        classes: meta.classes,
        version: meta.name || config.name || "onnx",
        axis_map: axisMap,
        calibration: meta.calibration || null,
        train_clip: meta.train_clip || null,
        proba: async function (win) {
          var clipped = clipWin(win, meta.train_clip, deps.Coach);
          var rot = deps.Predict.applyAxisMap(clipped, axisMap);
          var data, dims;
          if (inputKind === "features46") {
            data = Float32Array.from(deps.Predict.extractFeatures(rot));
            dims = [1, data.length];
          } else if (inputKind === "raw100") {
            data = flatten2d(rot);
            dims = [1, rot.length, rot[0].length];
          } else if (inputKind === "raw128") {
            var resampled = deps.Resample.resample128(rot);
            data = flatten2d(resampled);
            dims = [1, 128, resampled[0].length];
          } else {
            throw new Error("Unsupported ONNX input kind: " + inputKind);
          }
          var feeds = {};
          feeds[inputName] = new ort.Tensor("float32", data, dims);
          var results = await session.run(feeds);
          var outTensor = results[outputName];
          if (!outTensor) throw new Error("ไม่พบเอาต์พุต '" + outputName + "' ในโมเดล ONNX (มี: " + (session.outputNames || []).join(", ") + ")");
          return Array.prototype.slice.call(outTensor.data);
        }
      };
    }

    throw new Error("Unsupported predictor kind: " + kind);
  }

  createPredictor.resolveWasmPaths = resolveWasmPaths;
  root.createPredictor = createPredictor;
  root.createOrderedRunner = createOrderedRunner;
  root.Predictor = { createPredictor: createPredictor, createOrderedRunner: createOrderedRunner };
  if (typeof module !== "undefined") {
    module.exports = { createPredictor: createPredictor, createOrderedRunner: createOrderedRunner };
  }
})(typeof window !== "undefined" ? window : globalThis);
