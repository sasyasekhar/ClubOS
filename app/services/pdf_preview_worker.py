"""Rasterize a bounded page without initializing PDF forms or script actions."""
from contextlib import closing
import math
import resource
import sys


def main():
    resource.setrlimit(resource.RLIMIT_CPU, (4, 5))
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (768 * 1024**2, 768 * 1024**2))
    import pypdfium2 as pdfium

    page_number = int(sys.argv[1])
    longest_edge = int(sys.argv[2])
    with pdfium.PdfDocument(sys.stdin.buffer.read(10 * 1024**2 + 1)) as document:
        count = len(document)
        if not 1 <= page_number <= count:
            sys.exit(2)
        with closing(document[page_number - 1]) as page:
            width, height = page.get_size()
            if not all(math.isfinite(side) and 1 <= side <= 100000 for side in (width, height)):
                sys.exit(1)
            with closing(page.render(scale=min(2, longest_edge / max(width, height)), draw_annots=False)) as bitmap:
                sys.stdout.buffer.write(count.to_bytes(4, "big"))
                bitmap.to_pil().save(sys.stdout.buffer, format="PNG")


if __name__ == "__main__":
    main()
