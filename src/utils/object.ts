/**
 * 通用对象与字符串工具。
 */

/** 任意字典类型。 */
export type Dict<T = unknown> = Record<string, T>;

/** 去除字符串两端的引号。 */
export function trimQuote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
    if (
      (first === "“" && last === "”") ||
      (first === "‘" && last === "’") ||
      (first === "`" && last === "`")
    ) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/** 折叠连续空白。 */
export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

/** 对象浅拷贝并剔除 undefined。 */
export function omitUndefined<T extends Dict>(obj: T): Partial<T> {
  const result: Partial<T> = {};
  for (const key of Object.keys(obj) as Array<keyof T>) {
    if (obj[key] !== undefined) result[key] = obj[key];
  }
  return result;
}

/** 计算字符串的 md5（用于上传去重）。 */
export function isPlainObject(value: unknown): value is Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
