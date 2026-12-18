import React from "react";
import Button from "./components/Button";
import { helper } from "./util";
import "./styles.css";
import folder from "./folder";
export * from "./a";
export { x } from "./b.js";

const cjs = require("./cjs");
const lazy = () => import("./lazy");
const missing = require("./missing");
const dynamicName = require(someVariable);

export default function App() {
  return <Button label={helper(cjs, lazy, missing, folder, dynamicName)} />;
}
