import type { DataItem, Route } from '@/types';
import { parseDate } from '@/utils/parse-date';
import { fetchUpstream, requireItems } from '@/utils/route-failure';

interface ChangelogFeedItem {
    content_html?: string;
    date_modified?: string;
    date_published?: string;
    summary?: string;
    tags?: string[];
    title?: string;
    url?: string;
}

const rootUrl = 'https://docs.easylife365.cloud';
const currentUrl = `${rootUrl}/changelogs`;
// The site's own feed of its newest changelogs, with each one's full text.
const feedUrl = `${currentUrl}/feed.json`;

const productNames: Record<string, string> = {
    collab: 'Collaboration',
    identity: 'Identity',
    mail: 'Mail',
    meet: 'Meet',
    tipster: 'Tipster',
};

function getProductFromLink(link: string) {
    const product = link.match(/\/changelogs\/\d{4}\/\d{2}\/\d{2}\/([^/]+)\//)?.[1];

    return product ? (productNames[product] ?? product) : '';
}

function getDateFromLink(link: string) {
    const match = link.match(/\/changelogs\/(\d{4})\/(\d{2})\/(\d{2})\//);

    return match ? parseDate(`${match[1]}-${match[2]}-${match[3]}`) : undefined;
}

export const route: Route = {
    path: '/changelogs',
    name: 'Changelogs',
    categories: ['program-update'],
    example: '/easylife365/changelogs',
    maintainers: [],
    radar: [
        {
            source: ['docs.easylife365.cloud/changelogs'],
            target: '/changelogs',
        },
    ],
    handler,
    url: 'docs.easylife365.cloud/changelogs',
};

async function handler() {
    const feed = await fetchUpstream<{ items?: ChangelogFeedItem[] }>(feedUrl, { responseType: 'json' });
    const entries = Array.isArray(feed?.items) ? feed.items.filter((entry) => typeof entry?.url === 'string' && entry.url.length > 0) : [];

    const item = requireItems(entries, 'changelog entries').map((entry): DataItem => {
        const link = new URL(entry.url!, rootUrl).toString();
        const product = getProductFromLink(link);
        const rawTitle = entry.title || link.split('/').at(-1) || 'Untitled';
        const date = entry.date_published || entry.date_modified;

        return {
            title: product ? `${product}: ${rawTitle}` : rawTitle,
            link,
            description: entry.content_html || entry.summary || '',
            pubDate: date ? parseDate(date) : getDateFromLink(link),
            category: entry.tags?.length ? entry.tags : undefined,
        };
    });

    return {
        title: 'EasyLife 365 Changelogs',
        link: currentUrl,
        item,
        language: 'en' as const,
    };
}
