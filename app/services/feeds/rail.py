"""Live trains of every operator in one layer. On its own, because the readers of the operators sit in modules that build on each other."""

from asyncio import gather

from app.services.feeds import extra, world
from app.services.feeds.http import FeedError


async def rail(client, *_):
    operators = {"Amtrak": world.amtrak, "Finland": world.finland_trains, "Ireland": world.irish_rail, "Spain": extra.renfe_trains,
                 "Norway": extra.norway_trains, "Malaysia": extra.ktmb_trains, "Queensland": extra.queensland_trains}
    results = await gather(*(load(client) for load in operators.values()), return_exceptions=True)
    features = [feature for result in results if not isinstance(result, Exception) for feature in result]
    if all(isinstance(result, Exception) for result in results):
        raise FeedError("No rail operator responded.")
    failed = [name for name, result in zip(operators, results) if isinstance(result, Exception)]
    note = ("Live trains from Amtrak (US/Canada), Fintraffic (Finland), Irish Rail, Renfe (Spain), Entur (Norway), "
            "KTMB (Malaysia) and Queensland Rail.")
    return features, note + (f" Unavailable now: {', '.join(failed)}." if failed else "")
