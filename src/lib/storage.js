import { compressImage } from "./image";

// New elections keep compressed images in their document, avoiding unowned Storage uploads.
export async function uploadCandidateImage(file) {
  return compressImage(file, { maxDim: 720, maxBytes: 150 * 1024 });
}
