import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "bench"))

import segment as seg  # noqa: E402


def rect(x0, y0, x1, y1):
    return np.float32([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])


def test_collinear_merge_and_edge_split():
    img = np.full((300, 200, 3), 128, np.uint8)
    boxes, groups = seg.group_text_boxes(img, [rect(20, 20, 40, 100), rect(20, 130, 40, 260), rect(60, 30, 80, 250)])
    assert sorted(sorted(g) for g in groups) == [[0, 1], [2]]
    img[110:120] = 20  # a shelf board between the two lines
    _, groups = seg.group_text_boxes(img, [rect(20, 20, 40, 100), rect(20, 130, 40, 260)])
    assert len(groups) == 2
