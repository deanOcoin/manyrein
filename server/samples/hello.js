export function greeting(name) {
  return `Hello ${name}`;
}

export function hello(names) {
  return names.map((name) => greeting(name)).join("\n");
}
