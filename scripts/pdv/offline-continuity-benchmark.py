#!/usr/bin/env python3
"""Offline, local-only object-continuity benchmark for a PRIVATE preserved clip.

PRIVACY: run only on an authorized operator machine/container. Never commit, upload or log the
clip, frames or crops. Outputs are geometry/PTS/hash JSON (no pixels) and aggregate metrics.

Producer: OpenCV MOG2 background subtraction + greedy centroid tracker. It is deliberately labelled
NOT HOMOLOGATED (homologationReference=null) and classifies nothing (kind='unknown'): a foreground blob
cannot tell a bottle from a hand or a bag. Its purpose is to measure what continuity evidence a
fixed camera actually yields, then feed it to src/pdv-legal/object-continuity.ts unchanged.

usage: python3 -I scripts/pdv/offline-continuity-benchmark.py CLIP.mp4 ZONES.json OUT.json
ZONES.json: {"roiVersion":"v5","zones":[{"zoneId":..,"type":"service"|"ignore","polygon":[{"x":..,"y":..},..]}]}
"""
import hashlib, json, subprocess, sys

import cv2
import numpy as np

MIN_AREA, MAX_AREA = 0.0004, 0.05  # normalized blob area bounds (filters noise and whole-body motion)
GATE, MAX_MISSED = 0.06, 12        # same constants as defaultContinuityParams (gating; 1 s at 12 fps)


def pts_list(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time',
                          '-of', 'csv=p=0', path], capture_output=True, text=True, check=True).stdout.split()
    return [round(float(x) * 1000) for x in out]


def main(clip, zones_path, out_path):
    spec = json.load(open(zones_path))
    clip_sha = hashlib.sha256(open(clip, 'rb').read()).hexdigest()
    pts = pts_list(clip)
    cap = cv2.VideoCapture(clip)
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    def mask_of(t):
        m = np.zeros((h, w), np.uint8)
        for z in spec['zones']:
            if z['type'] == t:
                cv2.fillPoly(m, [np.array([[p['x'] * w, p['y'] * h] for p in z['polygon']], np.int32)], 255)
        return m
    service, ignore = mask_of('service'), mask_of('ignore')
    # Region of interest = hull of both service zones (includes the gap between counters) minus ignore masks.
    ys, xs = np.nonzero(service)
    roi = np.zeros((h, w), np.uint8); cv2.fillPoly(roi, [cv2.convexHull(np.stack([xs, ys], 1).astype(np.int32))], 255)
    roi[ignore > 0] = 0
    mog = cv2.createBackgroundSubtractorMOG2(history=600, varThreshold=32, detectShadows=True)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    frames, observations, tracks, next_id = [], [], {}, 0
    zone_activity = {z['zoneId']: [] for z in spec['zones'] if z['type'] == 'service'}
    zone_masks = {}
    for z in spec['zones']:
        if z['type'] == 'service':
            m = np.zeros((h, w), np.uint8); cv2.fillPoly(m, [np.array([[p['x'] * w, p['y'] * h] for p in z['polygon']], np.int32)], 255)
            zone_masks[z['zoneId']] = m
    i = 0
    while True:
        ok, img = cap.read()
        if not ok: break
        fid = f'{clip_sha[:12]}:{i}'
        frames.append({'frameId': fid, 'ptsMs': pts[i] if i < len(pts) else None, 'sha256': hashlib.sha256(img.tobytes()).hexdigest(), 'decoded': True})
        fg = mog.apply(img)
        fg = np.where(fg == 255, 255, 0).astype(np.uint8)  # drop shadows (127)
        fg = cv2.morphologyEx(cv2.morphologyEx(fg, cv2.MORPH_OPEN, kernel), cv2.MORPH_CLOSE, kernel)
        for zid, m in zone_masks.items():
            zone_activity[zid].append(round(float(np.count_nonzero(fg & m)) / max(1, np.count_nonzero(m)), 4))
        fg &= roi
        n, _, stats, cents = cv2.connectedComponentsWithStats(fg, 8)
        blobs = [(cents[k][0] / w, cents[k][1] / h) for k in range(1, n) if MIN_AREA <= stats[k][4] / (w * h) <= MAX_AREA]
        # Greedy nearest-neighbour association inside the gate; unmatched blobs open new local ids.
        used, assigned = set(), {}
        for tid, t in sorted(tracks.items(), key=lambda kv: kv[1]['missed']):
            best = min(((np.hypot(b[0] - t['x'], b[1] - t['y']), k) for k, b in enumerate(blobs) if k not in used), default=None)
            if best and best[0] <= GATE + 0.0667 * (t['missed'] + 1):  # 0.8/s * 1/12 s per elapsed frame
                used.add(best[1]); assigned[tid] = blobs[best[1]]
        for k, b in enumerate(blobs):
            if k not in used: assigned[f't{next_id}'] = b; next_id += 1
        for tid in list(tracks):
            if tid not in assigned:
                tracks[tid]['missed'] += 1
                if tracks[tid]['missed'] > MAX_MISSED: del tracks[tid]
        for tid, b in assigned.items():
            tracks[tid] = {'x': b[0], 'y': b[1], 'missed': 0}
            observations.append({'frameId': fid, 'trackId': tid, 'x': round(b[0], 5), 'y': round(b[1], 5), 'kind': 'unknown'})
        i += 1
    doc = {'version': 1, 'timelineId': f'offline:{clip_sha}', 'roiVersion': spec['roiVersion'], 'frames': frames,
           'observations': observations, 'zones': spec['zones'],
           'detector': {'name': 'opencv-mog2-centroid-offline-benchmark', 'homologationReference': None}}
    json.dump({'input': doc, 'clipSha256': clip_sha, 'zoneActivity': zone_activity, 'tracksOpened': next_id}, open(out_path, 'w'))
    print(json.dumps({'clipSha256': clip_sha, 'frames': len(frames), 'observations': len(observations), 'tracksOpened': next_id}))


if __name__ == '__main__':
    main(*sys.argv[1:4])
