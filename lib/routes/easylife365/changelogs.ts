import type { CheerioAPI } from 'cheerio';
import { load } from 'cheerio';
import pMap from 'p-map';

import cache from '@/utils/cache';
import got from '@/utils/got';
import { parseDate } from '@/utils/parse-date';

const rootUrl = 'https://docs.easylife365.cloud';
const changelogPathPattern = /^\/changelogs\/(\d{4})\/(\d{2})\/(\d{2})\/([^/]+)\/[^/]+\/?$/;

const productMap: Record<string, string> = {
    collab: 'Collaboration',
    identity: 'Identity',
    mail: 'Mail',
    meet: 'Meet',
    tipster: 'Tipster',
};

// Turns the Docusaurus post body into clean HTML for feed readers.
// Relative links and image URLs are resolved by the output middleware.
function getDescription($: CheerioAPI) {
    const body = $('#__blog-post-container').first();
    body.find('a.hash-link').remove();
    body.find('[class]').removeAttr('class');
    body.find('img').removeAttr('decoding loading');

    const availability = $('.product-intro li')
        .toArray()
        .map((el) => $(el).text().trim())
        .filter(Boolean);
    const availabilityHtml = availability.length ? `<p><em>${availability.join(' · ')}</em></p>` : '';

    return `${availabilityHtml}${body.html()?.trim() ?? ''}`;
}

export const route = {
    path: '/changelogs',
    name: 'Changelogs',
    categories: ['program-update'],
    example: '/easylife365/changelogs',
    maintainers: ['dein-github-name'],
    handler: async () => {
        const currentUrl = `${rootUrl}/changelogs`;

        const response = await got(currentUrl);
        const $ = load(response.data);

        const posts = new Map<string, RegExpMatchArray>();
        for (const el of $('a[href*="/changelogs/"]').toArray()) {
            const url = new URL($(el).attr('href') ?? '', rootUrl);
            const match = url.pathname.match(changelogPathPattern);
            if (url.origin === rootUrl && match) {
                posts.set(`${url.origin}${url.pathname.replace(/\/$/, '')}`, match);
            }
        }

        const item = await pMap(
            [...posts],
            ([link, [, yyyy, mm, dd, product]]) =>
                cache.tryGet(link, async () => {
                    const detailResponse = await got(link);
                    const detail$ = load(detailResponse.data);

                    const rawTitle = detail$('main h1').first().text().trim() || detail$('title').first().text().trim() || link.split('/').at(-1);
                    const datetime = detail$('main time[datetime]').first().attr('datetime') ?? `${yyyy}-${mm}-${dd}T00:00:00Z`;

                    return {
                        title: `${productMap[product] ?? product}: ${rawTitle}`,
                        link,
                        description: getDescription(detail$),
                        pubDate: parseDate(datetime),
                    };
                }),
            { concurrency: 5 }
        );

        return {
            title: 'EasyLife 365 Changelogs',
            link: currentUrl,
            item,
        };
    },
};
