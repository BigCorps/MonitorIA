import test from "node:test";
import assert from "node:assert/strict";
import {evidenceContext,evidenceWindow,evidenceListHref} from "../src/lib/evidence-navigation-context";
test("evidence links keep fiscal filters, multiple cameras and original period",()=>{
 const p=evidenceContext({cameras:"a,b",pdv_review:"difference",pdv_fiscal:"cancelled",pdv_terminal:"123",age:"adult",nav_from:"2026-12-01T00:00:00Z",nav_to:"2026-12-02T00:00:00Z",key:"not forwarded"});
 assert.equal(p.get("pdv_review"),"difference");assert.equal(p.get("cameras"),"a,b");assert.equal(p.has("key"),false);
 assert.ok(evidenceWindow(p));assert.ok(evidenceListHref(p).includes("pdv_fiscal=cancelled"));assert.ok(!evidenceListHref(p).includes("nav_from"));
});
