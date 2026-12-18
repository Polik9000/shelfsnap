#!/usr/bin/env python3
"""Download the PaddleOCR ONNX models used by the benchmark (RapidOCR conversions,
Apache-2.0) into $SHELFSNAP_MODELS (default ./models) and verify SHA-256.

    python research/bench/fetch_models.py
"""
import hashlib
import os
import urllib.request

BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx"
MODELS = {
    "ch_PP-OCRv5_det_mobile.onnx": ("PP-OCRv5/det", "4d97c44a20d30a81aad087d6a396b08f786c4635742afc391f6621f5c6ae78ae"),
    "ch_PP-OCRv4_det_mobile.onnx": ("PP-OCRv4/det", "d2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9"),
    "latin_PP-OCRv5_rec_mobile.onnx": ("PP-OCRv5/rec", "b20bd37c168a570f583afbc8cd7925603890efbcdc000a59e22c269d160b5f5a"),
    "en_PP-OCRv5_rec_mobile.onnx": ("PP-OCRv5/rec", "c3461add59bb4323ecba96a492ab75e06dda42467c9e3d0c18db5d1d21924be8"),
    "latin_PP-OCRv3_rec_mobile.onnx": ("PP-OCRv4/rec", "e9d7a33667e8aaa702862975186adf2012e3f390cc0f9422865957125f8071cf"),
}


def main():
    out = os.environ.get("SHELFSNAP_MODELS", os.path.join(os.getcwd(), "models"))
    os.makedirs(out, exist_ok=True)
    for name, (sub, sha) in MODELS.items():
        path = os.path.join(out, name)
        if not os.path.exists(path):
            print("downloading", name)
            urllib.request.urlretrieve(f"{BASE}/{sub}/{name}", path)
        got = hashlib.sha256(open(path, "rb").read()).hexdigest()
        print("ok" if got == sha else "CHECKSUM MISMATCH", name)
        if got != sha:
            raise SystemExit(1)


if __name__ == "__main__":
    main()
