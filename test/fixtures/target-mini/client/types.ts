export const loose: any = 1;
export function take(value: any): any {
  // @ts-expect-error this is on purpose
  return value.missing;
}
const text = "// @ts-ignore in a string is not a comment";
export { text };
