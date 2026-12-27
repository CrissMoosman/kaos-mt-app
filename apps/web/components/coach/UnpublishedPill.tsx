/** Marks a workout whose saved draft hasn't been published, so members still get the older version. */
export function UnpublishedPill() {
  return (
    <span className="pill warn" title="Saved changes aren’t published yet. Members still get the last published version. Open it in the builder and publish.">
      unpublished changes
    </span>
  );
}
