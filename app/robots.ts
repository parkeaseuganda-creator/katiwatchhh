import { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/panel/', '/admin/', '/profile/', '/reset-password/'],
    },
    sitemap: [
      'https://katiwatch.com/sitemap.xml',
      'https://katiwatch.com/sitemap-movies.xml',
      'https://katiwatch.com/sitemap-series.xml',
    ],
  }
}
