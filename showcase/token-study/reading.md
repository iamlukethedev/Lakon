Build the Reading screen and its API. Define a books table of Book with id (Id), owner (Id), title (Text), pages (whole Number) and readPages (whole Number). Each book has at least one page and readPages is between zero and pages. Data already exists.

GET /reading requires sign-in. Return only books owned by the signed-in account, excluding finished ones. Return an array, each element exactly {id, title, left}, where left is pages minus readPages. Sort by left ascending, then title alphabetically ignoring case. Titles use ASCII letters and spaces. No ties on both keys.

On Reading, load that endpoint and show a scrollable list in returned order. Each row shows the title and the exact text "Remaining: N" with N replaced by left. Show "All caught up" for an empty list. Support loading, error with retry, and refresh. No editing.
