# 46. Roles in the Share popover

Depends on: 45

The creator sees what each person can do in the Share popover on `/a/<id>`, can change it, and chooses a role when adding someone.

## Background

- `apps/app/src/share-panel.ts` builds the popover's HTML (`panel()`) and handles its POSTs (`handleShareRoute`). `apps/app/src/theme/share.js` sends each form with `fetch` and puts the returned HTML in place.
- Today the list of people is one form with a Remove button each. To change one person's role without sending the others, **each person gets their own form**, with a hidden `person` field.
- Taking edit rights away must disconnect that person's open editor at once. The room can't tell which connection is whose, so the popover announces `"access"` (ticket 43), and every page reconnects, through the Worker that checks access again. This needs ticket 43; if it isn't merged yet, wait or ask.

## Steps

1. `share-panel.ts`:

   ```ts
   const ROLE_LABELS: Record<Role, string> = { viewer: "Can view", editor: "Can edit" };

   /** theme/share.js sends a person's form as soon as their role is changed. */
   const roleSelect = (role: Role, label: string) =>
     `<select name="role" aria-label="${label}">${ROLES.map(
       (value) => `<option value="${value}"${value === role ? " selected" : ""}>${ROLE_LABELS[value]}</option>`,
     ).join("")}</select>`;
   ```

   `panel(id, visibility, grants: Grant[])`:

   ```ts
   const action = `method="post" action="${escapeHtml(PREFIX + id)}"`;
   // A form for each person, so that changing a role sends only theirs.
   const people = grants.map(({ email, role }) => {
     const text = escapeHtml(email);
     return `<li><form ${action}><input type="hidden" name="person" value="${text}"><span>${text}</span> ${roleSelect(role, `What ${text} can do`)} <button name="remove" value="${text}" aria-label="Remove ${text}">Remove</button></form></li>`;
   });
   ```

   The add form gets `${roleSelect("viewer", "What they can do")}` before its button. The list is a plain `<ul aria-label="Shared with">` (no outer form any more).

   In `handleShareRoute`:

   ```ts
   const [add, remove, person, wanted] = ["add", "remove", "person", "visibility"].map((name) => fields.get(name));
   // Missing means "viewer". Anything else that isn't a role is refused.
   const role = ROLES.find((value) => value === (fields.get("role") ?? "viewer"));

   // The Remove button is in a person's form, so it comes first.
   if (remove != null || add != null || person != null) {
     if (!role) return answer(400, "Choose what they can do.");
     const result =
       remove != null
         ? await revoke(env.DB, user, id, remove)
         : add != null
           ? await share(env.DB, user, id, add, role)
           : await setRole(env.DB, user, id, person!, role);
     if (!result.ok) {
       return result.error === "bad-email" ? answer(400, "That isn't an email address.") : answer(404, GONE);
     }
     // Open pages must check again whether this person may still be there, and still edit.
     if (remove != null || (person != null && role === "viewer")) await announce(env, id, "access");
     ...notes as today, plus: `${result.email} can edit` / `${result.email} can view` for a role change
   }
   ```

   Only announce when something changed: use `result.removed` for a remove and `result.changed` for a role change. (The prototype announced every time. Do better.) And announce `"access"` after the visibility is saved as `"private"`, if ticket 43 didn't already.

   Keep the existing body size limit and Origin check. Keep the order remove → add → role; a form with a person and a Remove button sends both `person` and `remove`.

2. `theme/share.js`:

   ```js
   // A person's role is sent as soon as it is chosen.
   popover.addEventListener("change", (event) => {
     if (event.target.name === "role" && event.target.form.elements.person) event.target.form.requestSubmit();
   });
   ```

   After the HTML is replaced, the focus goes back to that person's select:

   ```js
   // The button that had the focus is gone.
   const person = !body.has("remove") && body.get("person");
   const changed = person && popover.querySelector(`[name=person][value="${CSS.escape(person)}"]`);
   if (changed) changed.form.elements.role.focus();
   else popover.querySelector(body.has("visibility") ? "[name=visibility]:checked" : "[name=add]").focus();
   ```

   The select on the add form has no `person`, so it doesn't send anything by itself.

3. CSS: the select must fit on one line with the address and Remove, in the popover's width, in light and dark mode. A long address is cut with an ellipsis, as it is now (check).

4. Tests, `test/share-panel.test.ts`:
   - The popover shows each person's role selected.
   - Adding with `role=editor` makes an editor. Adding without a role makes a viewer. `role=owner` gets 400.
   - `person=<email>&role=editor` changes the role. For an address that has no grant, nothing is added.
   - A form with both `person` and `remove` removes.
   - A downgrade to viewer and a remove close a connected viewer socket with 4000 (connect one with `sockets.ts`). An upgrade to editor doesn't.
   - Someone who isn't the creator gets the same 404 as today, for each kind of POST.
   - If the existing tests assert `connect-src 'self'` exactly, ticket 42 changed it; fix them to the new value rather than deleting them.

## Accept when

- [ ] `pnpm check` passes, with the tests above
- [ ] By hand: add someone as an editor, change them to viewer, remove them, using only the keyboard. The focus never lands on `<body>`.
