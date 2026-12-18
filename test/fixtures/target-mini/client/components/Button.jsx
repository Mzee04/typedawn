import { helper } from "../util";

export default function Button({ label }) {
  return <button>{helper(label)}</button>;
}
