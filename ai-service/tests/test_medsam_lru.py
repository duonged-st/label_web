import unittest
from importlib.util import find_spec
from unittest.mock import Mock, patch

from PIL import Image


@unittest.skipUnless(all(find_spec(name) for name in ("torch", "numpy", "skimage")),
                     "Run inside the AI image with PyTorch and scikit-image")
class MedSamLruTests(unittest.TestCase):
    def test_reuse_refresh_and_eviction(self):
        import torch
        import medsam_model

        model = Mock()
        model.prompt_encoder.return_value = (None, None)
        model.mask_decoder.return_value = (torch.ones(1, 1, 2, 2), None)
        model.image_encoder.side_effect = lambda tensor: tensor.clone()
        with patch.object(medsam_model, "build_sam_vit_b") as build:
            build.return_value.to.return_value.eval.return_value = model
            sam = medsam_model.MedSAM("test", "cpu")

        def predict(index, x=0):
            image = Image.new("RGB", (8, 8), (index, 0, 255))
            return sam.predict(image, dict(x=x, y=0, width=4, height=4))["embeddingCached"]

        with patch.object(medsam_model.transform, "resize", side_effect=lambda pixels, *a, **kw: pixels):
            self.assertFalse(predict(0))
            first = model.mask_decoder.call_args.kwargs["image_embeddings"]
            for i in range(1, 32):
                self.assertFalse(predict(i))
            self.assertTrue(predict(0, x=2))
            self.assertIs(model.mask_decoder.call_args.kwargs["image_embeddings"], first)
            self.assertFalse(predict(32))
            self.assertTrue(predict(0))
            self.assertFalse(predict(1))
            self.assertEqual(len(sam._embeddings), 32)
            self.assertEqual(model.image_encoder.call_count, 34)
            self.assertEqual(model.mask_decoder.call_count, 36)
