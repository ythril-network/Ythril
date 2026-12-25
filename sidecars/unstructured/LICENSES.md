# unstructured sidecar — third-party licenses

The sidecar's own files (`Dockerfile`, `requirements.txt`, `known-conflicts.txt`) are part of Ythril and under Ythril's license.
The image is a **derivative of the maker's `unstructured-io/unstructured-api` image (Apache-2.0)**: it raises the packages below
and changes nothing else. All of them are permissive (no copyleft).

| Component | Version | License | Notes |
|---|---|---|---|
| unstructured-api | 0.1.16, digest-pinned in the Dockerfile | Apache-2.0 | The image this one is built from. |
| pillow | 13.0.0 | MIT-CMU | Reads and writes pictures. |
| anyio | 4.14.2 | MIT | Used by the web server of the service. |
| unstructured | 0.27.40 | Apache-2.0 | Splits a document into its elements. |
| unstructured-inference | 1.6.19 | Apache-2.0 | Runs the layout and table models. |
| pypdf | 6.21.4 | BSD-3-Clause | Reads PDF files. |
| filelock | 4.7.0 | MIT | File locks. |
| nh3 | 0.3.8 | MIT | Cleans HTML; new in the image, asked for by unstructured. |

The image is built on the operator's machine by `docker compose` and is never published. The maker's image holds further packages
under licenses of their own, among them NVIDIA's CUDA libraries under NVIDIA's license; they stay as the maker ships them, and
Ythril distributes none of them.

**Check the license before every bump** of the base image. The image holds no license file, so read the maker's repository:
<https://github.com/Unstructured-IO/unstructured-api/blob/main/LICENSE.md>.
