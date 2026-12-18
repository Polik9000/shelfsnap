# OCR models

| File | Origin | Licence |
|---|---|---|
| `ch_PP-OCRv5_det_mobile.onnx` | PaddleOCR PP-OCRv5 mobile text detector, ONNX conversion by RapidOCR (`https://www.modelscope.cn/models/RapidAI/RapidOCR`, tag v3.10.0, `onnx/PP-OCRv5/det/`) | Apache-2.0 |
| `latin_PP-OCRv5_rec_mobile.onnx` | PaddleOCR PP-OCRv5 Latin-script recogniser (Czech diacritics included), same source (`onnx/PP-OCRv5/rec/`) | Apache-2.0 |
| `latin_PP-OCRv5_dict.txt` | character dictionary extracted from the ONNX metadata (`character`) | Apache-2.0 |

Checksums are in `SHA256SUMS` (verified by `npm run models -- --check`).
PaddleOCR: https://github.com/PaddlePaddle/PaddleOCR (Apache-2.0).
RapidOCR: https://github.com/RapidAI/RapidOCR (Apache-2.0).
