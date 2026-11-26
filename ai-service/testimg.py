
from pathlib import Path
from urllib.request import urlretrieve

base = "https://data.lhncbc.nlm.nih.gov/public/Tuberculosis-Chest-X-ray-Datasets/Montgomery-County-CXR-Set/MontgomerySet"

files = [
    "MCUCXR_0001_0.png", "MCUCXR_0002_0.png",
    "MCUCXR_0003_0.png", "MCUCXR_0004_0.png",
    "MCUCXR_0005_0.png", "MCUCXR_0104_1.png",
    "MCUCXR_0108_1.png", "MCUCXR_0113_1.png",
    "MCUCXR_0117_1.png", "MCUCXR_0126_1.png"
]

folders = {
    "images": "CXR_png",
    "left_masks": "ManualMask/leftMask",
    "right_masks": "ManualMask/rightMask"
}

for local, remote in folders.items():
    Path(local).mkdir(exist_ok=True)
    for name in files:
        urlretrieve(f"{base}/{remote}/{name}",
                    f"{local}/{name}")

print("Downloaded 10 X-rays and their masks")