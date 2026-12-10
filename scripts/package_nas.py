"""Package the tracked NAS sources with versioned Compose settings for DSM."""

import argparse
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
NAS_FILES = [
    "VERSION", "compose.yaml", "Dockerfile", ".dockerignore", "setupmanual.md",
    "README.md", "initial-admin.env.example", "requirements.txt", "app.py",
    "native_sync.py", "calendar_sync.py", "calendar_holidays.py",
    "templates", "static", "server",
]


def package(output_dir):
    version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    if not re.fullmatch(r"[0-9][A-Za-z0-9_.-]{0,127}", version):
        raise ValueError("VERSION must be a Docker tag beginning with a digit")

    # Only ship tracked files; a working source folder can contain private NAS data.
    paths = subprocess.check_output(["git", "ls-files", "-z", "--", *NAS_FILES], cwd=ROOT)
    output_dir.mkdir(parents=True, exist_ok=True)
    dest = output_dir / f"famical-nas-{version}.zip"
    with NamedTemporaryFile(dir=output_dir, suffix=".tmp", delete=False) as temp:
        tmp = Path(temp.name)
    try:
        with ZipFile(tmp, "w", ZIP_DEFLATED) as archive:
            for relative in paths.decode().strip("\0").split("\0"):
                source = ROOT / relative
                if relative == "compose.yaml":
                    # DSM may open an explicit Compose file and does not invoke a shell.
                    compose = source.read_text(encoding="utf-8")
                    compose = compose.replace("${FAMICAL_VERSION:+versioned}", "versioned")
                    compose = re.sub(r"\$\{FAMICAL_VERSION:-[^}]*\}", version, compose)
                    archive.writestr(relative, compose)
                else:
                    archive.write(source, relative)
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)
    return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_dir", type=Path)
    print(package(parser.parse_args().output_dir))
