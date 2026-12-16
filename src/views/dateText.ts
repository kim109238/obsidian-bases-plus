export function parseDateText(text: string): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text.trim());
	if (!match) return null;

	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));

	return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateText(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatLikeText(original: string, date: Date): string {
	const time = /^\d{4}-\d{2}-\d{2}([T ].+)$/.exec(original.trim());
	const iso = formatDateText(date);

	return time ? `${iso}${time[1]}` : iso;
}

function pad(value: number): string {
	return value < 10 ? `0${value}` : String(value);
}
