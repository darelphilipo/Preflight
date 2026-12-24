/**
 * The packed story currently open in the reader.
 *
 * A background download must not delete the story someone is reading: the
 * packer keeps this one row, so a bookmark or reading position saved from the
 * open reader always has somewhere to go. It leaves with the next download
 * unless it was bookmarked.
 */
let openStoryId: string | null = null;

export function getOpenStoryId(): string | null {
  return openStoryId;
}

/** Mark a story open; the returned function releases it. */
export function holdOpenStory(articleId: string): () => void {
  openStoryId = articleId;
  return () => {
    if (openStoryId === articleId) openStoryId = null;
  };
}
