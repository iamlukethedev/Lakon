# Three small apps

Each file is a separate app. Give each its own project and database. No seed data is needed.

| File | Accounts | Try this |
| --- | --- | --- |
| [Studio diary](studio.lakon) | Two members | Book 09:00–10:00 tomorrow. With the other account, try 09:30–10:30 and then 10:00–11:00. Only the second should work. Only the owner can cancel. |
| [Pocket ledger](expenses.lakon) | Two members | Enter A$0.10 and A$0.20. Check the A$0.30 total. Sign in as the second member to see an empty ledger. |
| [Shared pantry](pantry.lakon) | A keeper and a member | As keeper, add Rice and restock once. Take the last unit as a member. Only the keeper can restock. |

## Run locally

From the repository root, with the project dependencies installed, use a new folder outside the repository. This Bash example starts the diary. Change the file and role for the other apps.

```bash
(cd lakon && npm run build)
cli="$PWD/lakon/bin/lakon.js"
folder="$(mktemp -d)/diary"
node "$cli" new "$folder"
mv "$folder/lakon" "$folder/starter"
mkdir "$folder/lakon"
cp lakon/examples/everyday/studio.lakon "$folder/lakon/app.lakon"
cd "$folder"
npm install
node "$cli" build
read -rs -p 'Test password (8+ characters) ' password
printf '%s\n' "$password" | node "$cli" add-user river member
unset password
node "$cli" dev --web
```

Repeat the password and account steps with a different username for the second account. Use the role `keeper` for the first pantry account. Use test data only.

The diary uses the server's local clock. Keep the device and server in the same time zone. Refresh a diary left open overnight. People can see occupied times but cannot see who booked them. The ledger uses Australian dollars. Pantry stock is counted in whole units.

## Run the checks

From the repository root, run `node --test lakon/test/everyday.test.ts`. These tests compile the files, check both sides of the generated code and send requests to temporary servers. They use test identities to check permissions. They do not exercise the sign-in screen.
