# Voice-ID model

`eres2net-en-voxceleb-16k.onnx` turns a few seconds of speech into a 192-number
voiceprint, so Fletcher can tell who's talking. It runs on the phone; no audio
leaves the device for this.

- Model: ERes2Net, English, trained on VoxCeleb, from the 3D-Speaker project
  by Alibaba's Tongyi Lab (`iic/speech_eres2net_sv_en_voxceleb_16k` on
  ModelScope), Apache License 2.0: https://github.com/modelscope/3D-Speaker
- ONNX export from sherpa-onnx's speaker-embedding models
  (huggingface.co/csukuangfj/speaker-embedding-models,
  `3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx`).
- Input: `x` [1, frames, 80] log-mel fbank (see app/js/voices/fbank.js),
  mean-normalized; output: `embedding` [1, 192].
- sha256: c4947caf150b8502fdd75bbe4089b971ab1ec42e90ee3ba547faca2cde44d9ee

# Face model ("He looks at you")

`blazeface-short-range.onnx` finds a face in a small picture from the front
camera, so Fletcher's eyes can follow you. It runs on the phone; the camera
pictures never leave the device for this.

- Model: BlazeFace (short range) from Google's MediaPipe,
  `face_detection_short_range.tflite` in the `@mediapipe/face_detection`
  npm package (0.4.1646425229), Apache License 2.0:
  https://github.com/google/mediapipe
- Converted to ONNX with tflite2onnx and checked against a NASA portrait
  (the astronaut test image from scikit-image, public domain).
- Input: `input` [1, 3, 128, 128] RGB in -1..1; outputs: `regressors`
  [1, 896, 16] (box and landmarks per anchor) and `classificators`
  [1, 896, 1] (face score before the sigmoid). Decoded in app/js/face/worker.js.
- sha256: 4a2f0f6755c598286c80b640a80a92a489832755d1560723b6f1b60cf21de246
