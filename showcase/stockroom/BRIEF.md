# Stockroom

Build the inventory app for a small workshop. The supplied shell signs in one member at a time. Every route requires sign-in. Members must never see, change or count another member's products or movements. Start empty. Persist products and a separate movement history. A product has a generated id, owner, name, category, quantity and minimum. A movement records a product, kind, units, note and server timestamp. Use plain whole numbers for counts. No money or barcode scanning.

## Contract

Use exactly these JSON responses with the given keys. Product = {id,name,category,quantity,minimum}. No owner in replies. Category is one of tools, parts, supplies. A product needs restocking when quantity <= minimum. Lists of products sort by name ascending ignoring case. Use standard runtime errors, including 401 unsigned, 400 invalid input and 404 for missing or someone else's ids.

1. POST /products takes name (required text up to 60), category, quantity and minimum (both whole 0..10000). Reject duplicate names ignoring case within one account with 409 "Name taken". Other members may reuse a name. Return the new Product. The initial quantity creates no movement.
2. GET /products returns a Product array.
3. GET /summary returns {products,units,low} with counts of products, total units and products needing restocking, including zeros.
4. GET /restock returns only products needing restocking with the additional key needed = minimum + 1 - quantity on each row.
5. GET /products/{id} returns one Product.
6. POST /products/{id}/move takes kind (receive or issue), units (whole 1..1000) and note (required text up to 100). Receive increases quantity. Issue decreases it. Reject issuing more than available with 409 "Insufficient stock". Never let simultaneous issues oversell. Update stock and log exactly one movement together. Return the updated Product. Failed requests change nothing.
7. GET /products/{id}/history returns only that product's movements newest first, each {id,kind,units,note,at} with at a date-time.

## Five screens

Use the supplied UI library. Every screen must be reachable. Provide validation and server errors, empty lists and up-to-date values after changes or navigation. Follow this navigation contract. Only Detail and History take parameters, both {id}.

- Dashboard is home. Show the three summary numbers with labels, links to NewProduct and Restock, a case-insensitive substring search on product name, and a product list. Each row shows name, category and quantity, warns for low stock, and opens Detail. Show "No products" when nothing matches.
- NewProduct has a labelled form for all four inputs, a category choice and a Save button. On success return to Dashboard.
- Detail shows name, category, quantity and minimum, a low-stock warning when appropriate and a History link. Include a form for receiving or issuing stock with kind choice, units, note and a Record button. Stay on this screen after saving and show the new quantity.
- Restock lists name, quantity, minimum and units needed for each low product. Each opens Detail. Empty message "All stocked".
- History shows time, kind, units and note for every movement of the selected product. Empty message "No movements".
