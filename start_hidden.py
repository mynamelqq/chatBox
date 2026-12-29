"""Run the chatPrism server without a console, keeping errors in a local log."""

import os
import sys
import traceback
from pathlib import Path


ROOT = Path(__file__).resolve().parent
LOG_PATH = ROOT / "data" / "server.log"


def main() -> None:
    os.chdir(ROOT)
    LOG_PATH.parent.mkdir(exist_ok=True)
    with LOG_PATH.open("a", encoding="utf-8", buffering=1) as log:
        sys.stdout = log
        sys.stderr = log
        try:
            import uvicorn

            uvicorn.run("server:app", host="127.0.0.1", port=8000)
        except BaseException:
            traceback.print_exc(file=log)
            raise


if __name__ == "__main__":
    main()
