// Fallback topic keywords for digests assembled before the LLM produced topics.
// Ranks terms by how many story titles mention them, so recurring subjects win
// over whatever happens to lead the first title.

const HEADLINE_FILLER = new Set(
	`a an and are as at be been but by can could did do does for from had has have he her his how i if in
	into is it its may might more most new no not of on or our out over says said say she should so than that
	the their them then there these they this those to too up us was we were what when where which who why will
	with would you your after amid about against before between during under while just only also still yet
	again back down off until via per vs versus near across around among toward towards upon within without
	one two three four five six seven eight nine ten first last next least set sets get gets got make makes
	made take takes took give gives gave go goes went come comes came see sees seen call calls called report
	reports reported finds find found shows show shown faces face facing grows grow grew signals signal
	remains remain leaves leave keeps keep kills kill killed dies die dead begins begin began ends end ended
	plans plan warns warn hits hit rises rise falls fall seeks seek raises raise moves move opens open closes
	close ahead probe probes investigates investigation alleged suspected global political uncertain major big
	huge top key record live page pages result results news update updates latest week weeks day days year
	years time times ceo chief head leader leaders official officials suspect suspects`.split(/\s+/),
);

// Adjacent words count as one name ("Jensen Huang") when they appear together
// in at least this share of the titles that mention either word.
const NAME_COHESION = 0.75;

interface Term {
	titles: number;
	firstSeen: number;
	forms: Map<string, number>;
}

function normalize(word: string): string {
	const lower = word.toLocaleLowerCase();
	return lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")
		? lower.slice(0, -1)
		: lower;
}

function isTopicWord(word: string | undefined): word is string {
	return (
		word !== undefined &&
		word.length > 1 &&
		!/^\d+$/.test(word) &&
		!HEADLINE_FILLER.has(word.toLocaleLowerCase())
	);
}

export function rankTitleKeywords(titles: string[], limit = 10): string[] {
	const terms = new Map<string, Term>();

	titles.forEach((title, titleIndex) => {
		const words = [...title.matchAll(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu)].map((match) =>
			match[0].replace(/['’]s$/u, ""),
		);
		const countedInTitle = new Set<string>();
		const count = (key: string, form: string, position: number) => {
			if (countedInTitle.has(key)) return;
			countedInTitle.add(key);
			const term = terms.get(key) ?? { titles: 0, firstSeen: position, forms: new Map() };
			term.titles++;
			term.forms.set(form, (term.forms.get(form) ?? 0) + 1);
			terms.set(key, term);
		};

		words.forEach((word, index) => {
			if (!isTopicWord(word)) return;
			const position = titleIndex * 1000 + index;
			count(normalize(word), word, position);
			const next = words[index + 1];
			if (isTopicWord(next))
				count(`${normalize(word)} ${normalize(next)}`, `${word} ${next}`, position);
		});
	});

	const ranked = [...terms]
		.filter(
			([key, term]) =>
				!key.includes(" ") ||
				(term.titles >= 2 &&
					key.split(" ").every((word) => term.titles >= NAME_COHESION * terms.get(word)!.titles)),
		)
		.sort(
			([keyA, a], [keyB, b]) =>
				b.titles - a.titles ||
				keyB.split(" ").length - keyA.split(" ").length ||
				a.firstSeen - b.firstSeen,
		);

	const usedWords = new Set<string>();
	const keywords: string[] = [];
	for (const [key, term] of ranked) {
		if (keywords.length === limit) break;
		const words = key.split(" ");
		if (words.some((word) => usedWords.has(word))) continue;
		words.forEach((word) => usedWords.add(word));
		const form = [...term.forms].sort((a, b) => b[1] - a[1])[0][0];
		keywords.push(
			form === form.toLocaleLowerCase() ? form[0].toLocaleUpperCase() + form.slice(1) : form,
		);
	}
	return keywords;
}
