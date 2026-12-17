import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");
test("guided camera setup uses full-width single-column image and editor across viewport widths", () => {
  const css = read("app/dashboard/cameras/guided-camera-profile.module.css");
  const contextCss = read("app/dashboard/onboarding-camera-context.module.css");
  const editorCss = read("app/dashboard/cameras/[cameraId]/camera-profile-panel.module.css");
  const guided = read("app/dashboard/cameras/guided-camera-profile.tsx");
  const editor = read("app/dashboard/cameras/[cameraId]/camera-profile-panel.tsx");
  assert.match(css, /\.previewGrid,\.reviewGrid\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
  assert.match(contextCss, /\.nameCard\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(contextCss, /\.shell\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(editor, /singleColumn\s*=\s*false/);
  assert.match(editor, /singleColumn\s*\?\s*\x60\$\{styles\.shell\} \$\{styles\.singleColumn\}/);
  assert.match(editorCss, /\.singleColumn \.grid,[\s\S]*?\.singleColumn \.aiGuidance form\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(editorCss, /\.singleColumn \.contentColumn\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible/);
  // The advanced panel is a sibling, never a nested grid in the right column.
  assert.match(guided, /<\/div>\s*<\/div>\s*<details className=\{styles\.advanced\}>/);
  assert.match(guided, /<CameraProfilePanel[\s\S]*?workspace=\{workspace\}\s+singleColumn\s*\/>/);
  assert.match(guided, /<\/details>\s*<div className=\{styles\.approval\}>\s*<form action=\{approvalAction\}>/);
  // Standard camera-detail page retains its existing default layout.
  assert.match(editorCss, /\.grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1\.08fr\) minmax\(390px, 0\.92fr\)/);
  assert.match(editorCss, /\.imageStage > img\s*\{[^}]*width:\s*100%;[^}]*height:\s*auto/);
  assert.match(editorCss, /\.zoneCanvasInteractive\s*\{[^}]*pointer-events:\s*auto/);
});
