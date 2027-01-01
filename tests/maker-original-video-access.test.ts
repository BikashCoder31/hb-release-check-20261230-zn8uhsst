import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';

void test('a retained workshop clip keeps original file access and its caption', async () => {
  const modules: Record<string, string> = {
    'cloudflare:workers': 'export const env={};',
    '@/lib/sellers/holiday-mode': 'export const holidayMessage="This shop is taking a break."; export async function readShopHolidays(_,ids){return {paused:ids.includes("away")}}',
    '@/lib/control-centre/access': 'export async function showControl(db,key,id){if(key==="shopStories")return id!=="disabled";if(key==="mediaZoom"||key==="shopReports")return false;if(key==="orders")return db.ordersOpen;if(key==="shopSharing"||key==="shopFollowing")return false;if(key!=="shopSearch")throw Error("Unexpected control");return id!=="disabled"}',
    '@/lib/db/d1': 'export function requireDatabase(env){return env}',
    '@/components/layout/site-header': 'export const SiteHeader=()=>null;',
    '@/components/layout/site-footer': 'export const SiteFooter=()=>null;',
    'next/navigation': 'export function notFound(){throw Error("Unexpected missing fictional maker")}',
    'next/link': 'import React from "react";export default function Link({children,...props}){return React.createElement("a",props,children)}',
    'next/image': 'import React from "react";export default function Image({unoptimized,...props}){return React.createElement("img",props)}',
    '@/lib/db/repositories/customers': 'export async function getPublicMakerProfile(){return {tradingName:"Fictional maker",participationRoute:"registered_seller",businessDescription:"Fictional retained profile",municipality:"Fictional town"}};export async function listPublishedProductsByMaker(){return [{id:"mug",slug:"cup",categorySlug:"kitchen",categoryName:"Kitchen",nameEn:"Clay cup",nameNe:"कप",pricePaisa:25000,purchasable:true,inventoryQuantity:3,preparationDays:0,offerSet:{display:{pricePaisa:25000,maximumPricePaisa:25000,from:false,compareAtPricePaisa:50000}}},{id:"ring",slug:"ring",categorySlug:"jewellery",categoryName:"Jewellery",nameEn:"Gold ring",pricePaisa:40000,purchasable:false,inventoryQuantity:1},{id:"vase",slug:"vase",categorySlug:"kitchen",categoryName:"Kitchen",nameEn:"Clay vase",pricePaisa:30000,purchasable:true,inventoryQuantity:0}]}',
    '@/lib/sellers/public-profile-media': 'export async function getReviewedPublicProfileExtras(){return {languages:[],craftExperience:[],socialLinks:{},media:[{id:"retained-workshop-video",kind:"workshop_video",caption:"Recorded workshop tour"}]}}',
  };
  const compiled = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: 'import Page from "./app/makers/[id]/page";import {env} from "cloudflare:workers";import {renderToStaticMarkup} from "react-dom/server";export async function render(id="fictional-maker",query={}){env.ordersOpen=id!=="order-pause";return renderToStaticMarkup(await Page({params:Promise.resolve({id}),searchParams:Promise.resolve(query)}))}' },
    bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
    plugins: [{ name: 'reviewed-presentation-only', setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => modules[args.path] ? { path: args.path, namespace: 'reviewed-fixture' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'reviewed-fixture' }, args => ({ contents: modules[args.path], loader: 'tsx', resolveDir: process.cwd() }));
    } }],
  });
  const loaded = { exports: {} as { render: (id?: string, query?: Record<string,string>) => Promise<string> } };
  compileFunction(compiled.outputFiles[0].text, ['require', 'module', 'exports'])(createRequire(import.meta.url), loaded, loaded.exports);
  const html = await loaded.exports.render();
  assert.match(html, /Fictional maker/);
  assert.ok(html.indexOf('Clay cup') < html.indexOf('Recorded workshop tour'));
  assert.ok(html.indexOf('Clay cup') < html.indexOf('Fictional retained profile'));
  assert.match(html, /50% OFF/i);
  const result = await loaded.exports.render('fictional-maker', {find:'कप',available:'1'});
  assert.match(result, /Clay cup/);
  assert.doesNotMatch(result,/Gold ring/);
  assert.match(html, /Ready to dispatch/);
  assert.match(html, /Clay vase/);
  const available = await loaded.exports.render('fictional-maker', {available:'1'});
  assert.match(available, /Clay cup/);
  assert.doesNotMatch(available, /Clay vase|Gold ring/);
  const paused = await loaded.exports.render('order-pause');
  assert.match(paused, /New orders (?:are )?paused/);
  assert.match(paused, /Clay cup/);
  assert.doesNotMatch(paused, /Ready to dispatch/);
  assert.doesNotMatch(await loaded.exports.render('order-pause', { available: '1' }), /Clay cup/);
  const disabled = await loaded.exports.render('disabled', {find:'cup',available:'1'});
  assert.match(disabled,/Gold ring/);
  assert.doesNotMatch(disabled,/Search this shop|Fictional retained profile|Recorded workshop tour|Meet the maker/);
  const away = await loaded.exports.render('away');
  assert.match(away, /This shop is taking a break/);
  assert.match(away, /Shop on a break/);
  assert.match(away, /Clay cup/);
  assert.doesNotMatch(await loaded.exports.render('away', { available: '1' }), /Clay cup/);
  assert.match(html, /Recorded workshop tour/);
  assert.match(html, /href="\/api\/profile-media\/retained-workshop-video"/);
  assert.match(html, /View original maker video/);
  assert.doesNotMatch(html, /<video|<track/);
});
