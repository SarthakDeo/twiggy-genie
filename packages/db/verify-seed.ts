import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is required");
}

const sql = postgres(databaseUrl);

try {
	const [counts] = await sql`
		SELECT
			(SELECT count(*)::integer FROM restaurants) AS restaurants,
			(SELECT count(*)::integer FROM dishes) AS dishes,
			(SELECT min(spice_level)::integer FROM dishes) AS min_spice,
			(SELECT max(spice_level)::integer FROM dishes) AS max_spice
	`;

	if (
		counts?.restaurants !== 120 ||
		counts.dishes !== 3000 ||
		counts.min_spice !== 0 ||
		counts.max_spice !== 5
	) {
		throw new Error(
			"Neon seed verification failed: row counts or spice range mismatch",
		);
	}

	console.log(
		`Neon seed verified: ${counts.restaurants} restaurants, ${counts.dishes} dishes, spice ${counts.min_spice}-${counts.max_spice}`,
	);
} finally {
	await sql.end();
}
