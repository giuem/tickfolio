import { z } from "zod";

/** 网址里的标签筛选，为空表示全部。 */
export const tagSchema = z.number().int().positive().optional();
