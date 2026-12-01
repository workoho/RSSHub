import { load } from 'cheerio';

import { parseDate } from '@/utils/parse-date';
import { fetchUpstream, requireItems } from '@/utils/route-failure';

export const route = {
    path: '/entra/whats-new',
    name: 'Microsoft Entra releases and announcements',
    categories: ['new-media', 'program-update'],
    example: '/microsoftlearn/entra/whats-new',
    maintainers: ['dein-github-name'],
    handler: async () => {
        const currentUrl = 'https://learn.microsoft.com/en-us/entra/fundamentals/whats-new';

        const page = await fetchUpstream(currentUrl);
        const $ = load(page);

        const item: Array<{
            title: string;
            link: string;
            description: string;
            guid: string;
            pubDate?: Date;
        }> = [];

        let currentMonth = '';

        $('h2, h3').each((_, el) => {
            const tagName = el.tagName?.toLowerCase();
            const text = $(el).text().trim();

            if (tagName === 'h2') {
                // Extract only "Month YYYY" from the heading text, ignoring any trailing anchor link characters
                const match = text.match(/([A-Za-z]+ \d{4})/);
                currentMonth = match ? match[1] : '';
                return;
            }

            if (tagName !== 'h3') {
                return;
            }

            const title = text;
            const blocks: string[] = [];
            let next = $(el).next();

            while (next.length) {
                const nextTag = next.get(0)?.tagName?.toLowerCase();

                if (nextTag === 'h2' || nextTag === 'h3') {
                    break;
                }

                const blockText = next.text().replaceAll(/\s+/g, ' ').trim();
                if (blockText) {
                    blocks.push(blockText);
                }

                next = next.next();
            }

            const fullTitle = currentMonth ? `${currentMonth}: ${title}` : title;
            const description = blocks.join('\n\n');
            const slug = encodeURIComponent(fullTitle.toLowerCase());

            item.push({
                title: fullTitle,
                link: currentUrl,
                description,
                guid: `${currentUrl}#${slug}`,
                pubDate: currentMonth ? parseDate(currentMonth, 'MMMM YYYY') : undefined,
            });
        });

        return {
            title: 'Microsoft Entra releases and announcements',
            link: currentUrl,
            item: requireItems(item, 'announcements'),
        };
    },
};
