const EVENT = "hayzen:flashcards-changed";

/** Tell every open view that flashcard due counts moved (a review, a new deck). */
export function notifyFlashcardsChanged(): void {
  window.dispatchEvent(new Event(EVENT));
}

export function onFlashcardsChanged(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
