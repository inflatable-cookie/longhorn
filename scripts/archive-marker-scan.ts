/** Return markers present in archive bytes; both control and release use this scan. */
export function archiveMarkerHits(
  bytes: Uint8Array,
  markers: ReadonlyArray<string>,
): Array<string> {
  const archive = Buffer.from(bytes);
  return markers.filter((marker) => archive.includes(marker));
}
