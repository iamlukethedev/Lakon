Build the Lockers screen and its APIs. Define a lockers table of Locker with id (Id), label (Text) and takenBy (optional Id, null means available). Data already exists. Both endpoints require sign-in.

GET /lockers returns all available lockers in alphabetical order by label as an array of exactly {id, label}. Labels are unique uppercase ASCII letters. POST /lockers/{id}/claim takes no body fields. Return 404 for a missing locker. If already taken, refuse with 409 and "Already taken". Otherwise set takenBy to the signed-in account ID and return exactly {id}. Competing claims for one locker must yield only one success.

On Lockers, load the list, show each label with a "Claim" button for that locker, and show "None available" if empty. Support scrolling, loading, error with retry, and refresh. Claim via the POST endpoint, show the server message on failure and refresh the list after success. No other actions.
