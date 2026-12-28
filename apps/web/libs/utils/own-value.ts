/** The entry of a table under a name that comes from outside: `constructor` and `__proto__` are names like any other, and not in the table. */
export const ownValue = <Value>(table: Record<string, Value>, name: string): Value | undefined =>
  Object.hasOwn(table, name) ? table[name] : undefined;
