import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRazorpayScript } from '../src/lib/loadRazorpayScript';
import { productImages } from '../src/lib/productImages';

test('a failed SDK request can be retried; concurrent callers share one download', async () => {
  class Script extends EventTarget {
    remove() { attached.delete(this); }
  }
  const attached = new Set<Script>();
  const browser: { Razorpay?: unknown } = {};
  Object.assign(globalThis, {
    window: browser,
    document: {
      querySelector: () => [...attached][0],
      createElement: () => new Script(),
      head: { appendChild: (script: Script) => attached.add(script) },
    },
  });
  try {
    const first = loadRazorpayScript();
    assert.equal(loadRazorpayScript(), first);
    assert.equal(attached.size, 1);
    [...attached][0].dispatchEvent(new Event('error'));
    assert.equal(await first, false);
    assert.equal(attached.size, 0);
    const retry = loadRazorpayScript();
    assert.equal(attached.size, 1);
    browser.Razorpay = class {};
    [...attached][0].dispatchEvent(new Event('load'));
    assert.equal(await retry, true);
    assert.equal(await loadRazorpayScript(), true);
    assert.equal(attached.size, 1);
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('legacy media and explicit primary flags survive catalogue reads', () => {
  const main = 'https://shop.example/primary.webp';
  const other = '/gallery.jpg';
  const expected = [{url: main, is_primary:true}, {url:other, is_primary:false}];
  for (const primary of [{isPrimary:true}, {is_primary:true}]) {
    assert.deepEqual(productImages(JSON.stringify([other,{image:main,...primary},main])), expected);
  }
  assert.deepEqual(productImages('//shop.example/primary.webp'), expected.slice(0,1));
  assert.deepEqual(productImages(main), expected.slice(0,1));
  assert.deepEqual(productImages('[malformed'), []);
  assert.deepEqual(productImages('/placeholder.jpg'), []);
});

test('production and preview credentials cannot be interchanged', async () => {
  const {razorpayEnvironmentMatches} = await import('../src/lib/razorpayMode');
  const matches = () => razorpayEnvironmentMatches(process.env.RAZORPAY_KEY_ID || '');
  const keys = ['VERCEL_ENV', 'RAZORPAY_MODE', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'];
  const previous = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    // Deliberately invalid local identifiers; this test never contacts the gateway.
    Object.assign(process.env, {RAZORPAY_KEY_SECRET:'fixture', RAZORPAY_WEBHOOK_SECRET:'fixture',
      VERCEL_ENV:'production', RAZORPAY_MODE:'live', RAZORPAY_KEY_ID:'rzp_test_fixture'});
    assert.equal(matches(), false);
    process.env.RAZORPAY_KEY_ID = 'rzp_live_fixture';
    assert.ok(matches());
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    assert.equal(matches(), false);
    process.env.VERCEL_ENV = 'preview';
    process.env.RAZORPAY_MODE = 'test';
    assert.equal(matches(), false);
    process.env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
    assert.ok(matches());
  } finally {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('seller subtotals conserve fractional legacy prices and never allocate negative spare paise', async () => {
  const {buildSellerBuckets} = await import('../src/lib/razorpayOrderService');
  for (const sellers of [['a', 'a'], ['a', 'b']]) {
    const items = sellers.map((sellerId, i) => ({sellerId, productId:String(i), title:'Test item', price:1.004, quantity:1}));
    const buckets = buildSellerBuckets({items, shippingAmount:70, taxAmount:0.36, discountAmount:0});
    assert.equal(buckets.reduce((n,b) => n + Math.round(b.totalAmount * 100), 0), 7237);
    assert.equal(buckets.reduce((n,b) => n + Math.round(b.subtotal * 100), 0), 201);
  }
  const {allocateProportionally} = await import('../src/lib/razorpay');
  const shares = allocateProportionally(0.03, [1,1,1,1,1,1]);
  assert.ok(shares.every(n => n >= 0));
  assert.equal(shares.reduce((sum,n) => sum + Math.round(n*100),0),3);
});

test('only public MP4 and HLS in the authorized seller folder are accepted', async () => {
  const {sellerVideoUrl} = await import('../src/lib/productVideo');
  const origin='https://shop.supabase.co';
  const prefix=origin+'/storage/v1/object/public/product-videos/seller-a/';
  for(const path of ['demo.mp4','how-to/index.m3u8']) assert.equal(sellerVideoUrl(prefix+path,'seller-a',origin),prefix+path);
  for(const src of [prefix+'a.svg',prefix+'a.mp4?token=secret',prefix+'../seller-b/movie.mp4',
    prefix+'%2e%2e%2fseller-b/movie.mp4',prefix.replace('shop.supabase.co','other.supabase.co')+'a.mp4'])
    assert.equal(sellerVideoUrl(src,'seller-a',origin),null);
});
