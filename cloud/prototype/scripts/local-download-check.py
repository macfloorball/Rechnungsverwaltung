#!/usr/bin/env python3
"""Synthetic loopback smoke helper; never a production download client."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from backend.document_storage import DocumentStore
from backend.file_transfer import receive_file


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Smoke redirects are forbidden")


def require(condition):
    if not condition:
        raise ValueError("Local download smoke check failed")


def main():
    body = json.load(sys.stdin)
    directory = Path(body["directory"]).resolve()
    root = Path(tempfile.gettempdir()).resolve()
    require(directory.is_relative_to(root) and directory != root)
    require(directory.relative_to(root).parts[0].startswith("ttc-local-download-smoke-"))
    metadata = body["metadata"]
    file_id = UUID(metadata["fileId"])
    require(str(file_id) == metadata["fileId"])
    name = f"cloud-{file_id}.pdf"
    store = DocumentStore(directory)
    sentinel = directory / "existing-invoice.pdf"
    sentinel_content = b"Existing local invoice must remain byte-identical.\n"

    if body["mode"] == "download":
        endpoint = urlsplit(body["origin"])
        require(endpoint.scheme == "http" and endpoint.hostname in {"localhost", "127.0.0.1"})
        require(endpoint.port is not None and endpoint.path in {"", "/"})
        require(not endpoint.query and not endpoint.fragment and not endpoint.username and not endpoint.password)
        store.save_new(sentinel.name, sentinel_content)
        opener = build_opener(ProxyHandler({}), NoRedirect())

        def download():
            request = Request(body["origin"] + "/api/v1/files/" + str(file_id), headers={
                "Cookie": body["cookie"], "Origin": body["origin"], "Accept": metadata["mimeType"],
            })
            with opener.open(request, timeout=15) as response:
                require(response.status == 200)
                require(response.headers.get_content_type() == metadata["mimeType"])
                require(response.headers.get("X-Content-SHA256") == metadata["sha256"])
                length = response.headers.get("Content-Length")
                if length is not None:
                    require(length.isascii() and length.isdigit() and int(length) == metadata["size"])
                return receive_file(store, iter(lambda: response.read(65536), b""),
                                    file_id=file_id, role=metadata["role"], mime_type=metadata["mimeType"],
                                    expected_size=metadata["size"], expected_sha256=metadata["sha256"])

        path, identity = download()
        require(identity == store.get_identity(name))
        require(hashlib.sha256(path.read_bytes()).hexdigest() == metadata["sha256"])
        try:
            download()
        except FileExistsError:
            pass
        else:
            raise ValueError("Repeated download replaced the local file")
        require(store.get_identity(name) == identity)
        require(sentinel.read_bytes() == sentinel_content)
        require(not list(directory.glob(".ttc-document-write-*")))
        return {"downloaded": True, "repeatNoClobber": True, "name": name,
                "identity": {key: str(value) for key, value in vars(identity).items()}, "sha256": metadata["sha256"], "size": metadata["size"]}

    require(body["mode"] == "offline")
    # Deliberately no origin/cookie/opener in this phase. The parent has stopped
    # the owned Worker before invoking us in a new Python process.
    receipt = body["receipt"]
    require(receipt["name"] == name)
    with store.open_read(name) as stream:
        hasher = hashlib.sha256()
        for chunk in iter(lambda: stream.read(65536), b""):
            hasher.update(chunk)
        digest = hasher.hexdigest()
    require(digest == metadata["sha256"] == receipt["sha256"])
    require({key: str(value) for key, value in vars(store.get_identity(name)).items()} == receipt["identity"])
    require(store.get_identity(name).size == metadata["size"])
    require(sentinel.read_bytes() == sentinel_content)
    return {"offline": True, "identityPreserved": True, "existingInvoicePreserved": True}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception:
        # Never disclose Cookie, URL, credentials or response body in diagnostics.
        print("local_download_check_failed", file=sys.stderr)
        sys.exit(1)
