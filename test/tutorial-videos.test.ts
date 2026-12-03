import test from "node:test";
import assert from "node:assert/strict";
import { tutorialVideoId, tutorialVerticalQuery } from "../src/components/tutorial/tutorial-videos";
test("tutorials select the requested videos by product and orientation", () => {
  assert.equal(tutorialVideoId("protect", true), "qab4zLYTUGs");
  assert.equal(tutorialVideoId("protect", false), "VLdg7XOuD5U");
  assert.equal(tutorialVideoId("standard", true), "niTzrMGa6Kw");
  assert.equal(tutorialVideoId("standard", false), "P-4NCI9W8jM");
  assert.equal(tutorialVerticalQuery, "(max-width: 900px) and (orientation: portrait)");
});
