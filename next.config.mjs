/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'images.pexels.com' },
      { protocol: 'https', hostname: 'm.media-amazon.com', pathname: '/images/I/**', search: '' },
      { protocol: 'https', hostname: 'images.unsplash.com' },
      { protocol: 'https', hostname: 'shoptantra.in' },
      // Supabase Storage hosts seller logos and product photos. Without these
      // entries next/image refuses to optimise them and the storefront shows
      // broken images even though the files exist. Wildcards keep this working
      // across Supabase projects/regions without hardcoding one hostname.
      { protocol: 'https', hostname: '*.supabase.co' },
      { protocol: 'https', hostname: '*.supabase.in' },
    ],
  },
  async redirects() {
    return [
      { source: '/mobile-preview', destination: '/', permanent: true },
      { source: '/download-app', destination: '/', permanent: true },
      { source: '/downloads/SHOPTANTRA.apk', destination: '/', permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
