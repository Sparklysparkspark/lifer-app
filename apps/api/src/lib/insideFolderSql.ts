/** SQL: `child` is inside folder `parent`, with either separator (a Windows install stores backslashes). */
export const insideFolderSql = (parent: string, child: string) =>
  `left(${child}, length(${parent}) + 1) IN (${parent} || '/', ${parent} || E'\\\\')`;
