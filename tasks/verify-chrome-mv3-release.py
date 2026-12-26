"""Print the SHA-256 of the Chrome MV3 ZIP after comparing every member with the tested release."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
from stat import S_IFMT, S_IFREG
from zipfile import ZipFile


def verify_release(release: Path) -> str:
    unpacked = release / "chrome-mv3"
    entries = list(unpacked.rglob("*"))
    if unpacked.is_symlink() or any(entry.is_symlink() for entry in entries):
        raise ValueError("Unexpected symlink in the unpacked release")
    expected = {entry.relative_to(unpacked).as_posix(): entry for entry in entries if entry.is_file()}
    if "manifest.json" not in expected:
        raise ValueError("Missing Chrome MV3 manifest")
    candidate = release / "darkreader-chrome-mv3.zip"
    if candidate.is_symlink():
        raise ValueError("Unexpected symlink for the candidate archive")
    data = candidate.read_bytes()
    with ZipFile(BytesIO(data)) as archive:
        names = archive.namelist()
        if len(names) != len(expected) or set(names) != expected.keys():
            raise ValueError("ZIP members differ from the unpacked release")
        for member in archive.infolist():
            if S_IFMT(member.external_attr >> 16) not in (0, S_IFREG):
                raise ValueError(f"Unexpected ZIP member type: {member.filename}")
            if archive.read(member) != expected[member.filename].read_bytes():
                raise ValueError(f"ZIP member differs from the tested file: {member.filename}")
    return sha256(data).hexdigest()


if __name__ == "__main__":
    print(verify_release(Path("build/release")))
