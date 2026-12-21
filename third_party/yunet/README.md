# YuNet face detector

Two sizes of YuNet (Shiqi Yu), the light-weight face detector that OpenCV
ships in the OpenCV Zoo:

| File | Input | SHA-256 | Use |
|---|---|---|---|
| `yunet_s_320_320.onnx` | 320 x 320 | `beb05bf2378aee45cd7c41056da07265b7bb91041ed1b06f923819a9c744ec36` | default: about 30 ms, faces from about 60 px tall in HD |
| `yunet_s_640_640.onnx` | 640 x 640 | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` | "Also small faces": about 140 ms |

The 640 file is byte for byte OpenCV's `face_detection_yunet_2023mar.onnx`.
Times are for one detection on a GitHub runner core (release build).

- Source: [ShiqiYu/libfacedetection.train](https://github.com/ShiqiYu/libfacedetection.train),
  `onnx/yunet_s_320_320.onnx` and `onnx/yunet_s_640_640.onnx`, commit 3e238d4
- License: BSD 3-Clause, see [LICENSE](LICENSE) (the OpenCV Zoo copy is MIT)
- Paper: Wu, Peng and Yu, *YuNet: A Tiny Millisecond-level Face Detector*,
  Machine Intelligence Research, 2023

The model is built into the app (`src-tauri/src/faces.rs`) and run with
[tract](https://github.com/sonos/tract) on the picture preview, a few times
a second. Input: 1 x 3 x N x N, BGR, 0..255. Output per face: a box, five
landmarks (eyes, nose tip, mouth corners) and a score.
