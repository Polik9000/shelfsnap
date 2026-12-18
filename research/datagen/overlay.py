#!/usr/bin/env python3
"""Draw ground-truth polygons and labels over dataset images for manual checking.

Usage: python research/datagen/overlay.py dataset/synthetic/test/synth_test_000.json out.jpg
"""
import json
import sys

import cv2
import numpy as np


def main(gt_path, out_path):
    gt = json.load(open(gt_path, encoding="utf-8"))
    img = cv2.imread(gt_path.rsplit("/", 1)[0] + "/" + gt["image"])
    for b in gt["books"]:
        poly = np.int32(b["polygon"])
        if not b.get("has_title", True):
            color = (128, 128, 128)
        elif b.get("in_catalog"):
            color = (0, 200, 0)
        else:
            color = (0, 140, 255)
        cv2.polylines(img, [poly], True, color, 2)
        cx, cy = poly.mean(axis=0).astype(int)
        cv2.putText(img, str(b["idx"]), (cx - 8, cy), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 4)
        cv2.putText(img, str(b["idx"]), (cx - 8, cy), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1)
    cv2.imwrite(out_path, img)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
