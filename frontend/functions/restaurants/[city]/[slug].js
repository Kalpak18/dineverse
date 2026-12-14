import { cafeMeta } from '../../../edge/cafeMeta.js';

// /restaurants/:city/:slug
export const onRequestGet = (ctx) => cafeMeta(ctx, ctx.params.slug);
