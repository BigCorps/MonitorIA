"""Local experimental YOLOX-nano/OpenCV CPU runner. No network or SKU inference."""
import base64
import hashlib
import json
import sys
import time
import resource
from pathlib import Path

MODEL_SHA256 = 'c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d'

def run(model, data):
    import cv2
    import numpy as np
    if hashlib.sha256(Path(model).read_bytes()).hexdigest() != MODEL_SHA256:
        raise ValueError('model_digest')
    cv2.setNumThreads(2)
    net = cv2.dnn.readNetFromONNX(model)
    net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
    net.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)
    grids, strides = [], []
    for stride in (8, 16, 32):
        y, x = np.meshgrid(np.arange(416 // stride), np.arange(416 // stride), indexing='ij')
        grids.append(np.stack((x, y), axis=2).reshape(-1, 2))
        strides.append(np.full(((416 // stride) ** 2, 1), stride))
    grid, stride = np.concatenate(grids), np.concatenate(strides)
    output = []
    wall, cpu = time.perf_counter(), time.process_time()
    if not 2 <= len(data['frames']) <= 12000:
        raise ValueError('frame_limit')
    for frame in data['frames']:
        raw = base64.b64decode(frame['jpeg'], validate=True)
        if len(raw) > 1024 * 1024:
            raise ValueError('image_limit')
        img = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
        if img is None or img.shape[0] * img.shape[1] > 640 * 640:
            raise ValueError('image_invalid')
        h, w = img.shape[:2]
        ratio = min(416 / h, 416 / w)
        resized = cv2.resize(img, (int(w * ratio), int(h * ratio)))
        canvas = np.full((416, 416, 3), 114, dtype=np.uint8)
        canvas[:resized.shape[0], :resized.shape[1]] = resized
        # Official YOLOX preprocessing: BGR, 0..255, CHW, top-left padding.
        net.setInput(canvas.transpose(2, 0, 1)[None].astype(np.float32))
        pred = net.forward()[0]
        if pred.shape != (3549, 85) or not np.isfinite(pred).all():
            raise ValueError('model_output')
        pred[:, :2] = (pred[:, :2] + grid) * stride
        pred[:, 2:4] = np.exp(pred[:, 2:4]) * stride
        classes = pred[:, 5:].argmax(axis=1)
        scores = pred[:, 4] * pred[np.arange(len(pred)), classes + 5]
        boxes, confidences, labels = [], [], []
        # All classes retained as object candidates. People are occluders, never products.
        for p, cls, score in zip(pred, classes, scores):
            if score < .1:
                continue
            x, y = (p[:2] - p[2:4] / 2) / ratio
            bw, bh = p[2:4] / ratio
            boxes.append([float(x), float(y), float(bw), float(bh)])
            confidences.append(float(score)); labels.append(int(cls))
        selected = cv2.dnn.NMSBoxes(boxes, confidences, .1, .45)
        objects = []
        for i in np.asarray(selected).reshape(-1):
            x, y, bw, bh = boxes[i]
            objects.append({'box': [max(0., min(1., x / w)), max(0., min(1., y / h)),
                                     max(0., min(1., (x + bw) / w)), max(0., min(1., (y + bh) / h))],
                            'confidence': confidences[i], 'classId': labels[i]})
        output.append({'timestamp': frame['timestamp'], 'objects': objects})
    return {'frames': output, 'metrics': {'wallMs': (time.perf_counter() - wall) * 1000,
            'cpuMs': (time.process_time() - cpu) * 1000,
            'peakRssKiB': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            'frames': len(output), 'modelSha256': MODEL_SHA256, 'runtime': 'opencv-' + cv2.__version__,
            'providerCalls': 0, 'providerCostUsd': 0, 'computeCostUsd': None}}

if __name__ == '__main__':
    try:
        raw = sys.stdin.buffer.read(96 * 1024 * 1024 + 1)
        if len(raw) > 96 * 1024 * 1024:
            raise ValueError('input_limit')
        print(json.dumps(run(sys.argv[1], json.loads(raw)), allow_nan=False))
    except Exception:
        # Never print paths, images, vendor errors, or secrets.
        print('pdv_detector_failed', file=sys.stderr)
        sys.exit(1)
