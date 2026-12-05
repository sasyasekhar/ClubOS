import { expect, test } from "@playwright/test";

async function login(page, fixture, role) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(fixture[role]);
  await page.getByLabel("Password").fill(fixture.password);
  await page.getByRole("button",{name:"Log in",exact:true}).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.locator("#identity")).toBeVisible();
}
const dataFor = name => JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[name];

test("student submits a draft without category or attachments and a teacher publishes it",async ({page,browser,browserName,baseURL})=>{
  const data=dataFor(browserName);
  await login(page,data,"student");
  await page.goto("/app/club?club="+data.club);
  const form=page.getByRole("form",{name:"New activity"});
  const title="Field notes "+Date.now();
  await form.getByLabel("Title",{exact:true}).fill(title);
  await form.getByLabel("Description").fill("Observations from the club garden.");
  await form.getByLabel("Activity date").fill("2026-11-30");
  await form.getByRole("button",{name:"Save draft"}).dblclick();
  await expect(page).toHaveURL(/\/app\/revision\?/);
  const revision=page.url();
  await page.getByRole("button",{name:"Submit activity"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Submit activity"}).click();
  await expect(page.getByRole("heading",{name:/Revision 1 · pending/i})).toBeVisible();
  const teacher=await browser.newPage({baseURL});
  await login(teacher,data,"teacher");
  await teacher.goto(revision);
  await teacher.getByLabel("Decision").selectOption("CHANGES_REQUESTED");
  await teacher.getByRole("button",{name:"Submit review"}).click();
  await expect(teacher.getByLabel("Explanation")).toBeFocused();
  await expect(teacher.getByText("Explain what the student needs to change.")).toBeVisible();
  await teacher.getByLabel("Decision").selectOption("APPROVED");
  await teacher.getByRole("button",{name:"Submit review"}).click();
  await teacher.getByRole("dialog").getByRole("button",{name:"Submit review"}).click();
  await expect(teacher.getByRole("heading",{name:/Revision 1 · approved/i})).toBeVisible();
  await page.goto("/app/published");
  await expect(page.getByRole("heading",{name:title})).toBeVisible();
  await teacher.close();
});

test("private navigation, collapse, mobile More, expiry and same-school discovery",async ({page,browserName})=>{
  const data=dataFor(browserName);
  await login(page,data,"admin");
  await page.getByRole("button",{name:"Collapse sidebar"}).click();
  await page.locator("#desktop-destinations").getByRole("link",{name:"Clubs",exact:true}).click();
  await expect(page.getByRole("button",{name:"Expand sidebar"})).toBeVisible();
  await expect(page.locator('#desktop-destinations [aria-current]')).toHaveAccessibleName("Clubs");
  await page.goBack(); await expect(page.locator('#desktop-destinations [aria-current]')).toHaveAccessibleName("Overview");
  await page.goForward();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole("button",{name:"More",exact:true}).click();
  await page.getByRole("dialog").getByRole("link",{name:"Impersonation"}).click();
  await page.getByLabel("Search by name").fill("Test");
  await expect(page.locator("#account-list button")).toHaveCount(2);
  await page.locator("#account-list button").filter({hasText:"Test student"}).click();
  await page.getByLabel("Reason (required)").fill("Verify read-only student view");
  await page.getByRole("button",{name:"Start impersonation"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Start impersonation"}).click();
  await expect(page.getByRole("timer")).toContainText("remaining");
  await page.reload();
  await expect(page.getByRole("button",{name:"End impersonation"})).toHaveCount(1);
  await page.getByRole("button",{name:"End impersonation"}).click();
  await expect(page.locator("#live-banner")).toBeHidden();
  await page.context().clearCookies();
  await page.reload();
  await expect(page).toHaveURL(/login\?expired=1$/);
  await expect(page.getByRole("status")).toContainText("session has expired");
});

test("public registration identifies required terms and stays closed",async ({page})=>{
  await page.goto("/");
  await page.getByRole("link",{name:"Sign up"}).click();
  await page.getByRole("link",{name:"Join a school"}).click();
  await page.getByLabel("School role").selectOption("STUDENT");
  await page.getByLabel("School code").fill("CLB-FIXTURE");
  await page.getByRole("button",{name:"Continue"}).click();
  await page.getByLabel("Full name").fill("Test User");
  await page.getByLabel("Username").fill("example");
  await page.getByLabel("Email").fill("fixture@example.com");
  await page.getByLabel("Password").fill("fixture-password-only");
  const accept=page.getByRole("checkbox");
  await expect(accept).not.toBeChecked();
  await page.getByRole("button",{name:"Register",exact:true}).click();
  await expect(accept).toBeFocused();
  await accept.check();
  await page.getByRole("button",{name:"Register",exact:true}).click();
  await expect(page.getByRole("status")).toContainText("closed");
});

test("loading terminates with retry and respects reduced motion",async ({page,browserName})=>{
  const data=dataFor(browserName);
  await login(page,data,"student");
  await page.emulateMedia({reducedMotion:"reduce"});
  let release;
  const pause=new Promise(resolve=>release=resolve);
  await page.route("**/workspace/context",async route=>{await pause;await route.fulfill({status:503});});
  await page.goto("/app/activities");
  await expect(page.locator("#loading")).toBeVisible();
  expect(await page.locator(".skeleton-content").evaluate(e=>getComputedStyle(e).animationName)).toBe("none");
  release();
  await expect(page.locator("#loading")).toBeHidden();
  await page.unroute("**/workspace/context");
  await page.getByRole("button",{name:"Retry loading"}).click();
  await expect(page.getByRole("heading",{name:"My activity revisions"})).toBeVisible();
});

test("desktop and mobile controls retain focus, contrast, rounded edges and safe width",async ({page,browserName})=>{
  const { default: AxeBuilder }=await import("@axe-core/playwright");
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,dataFor(browserName),"student");
  for(const width of [320,390,768,1024,1440]) {
    await page.setViewportSize({width,height:850});
    await page.goto("/app/clubs");
    await page.getByText("Register a new club",{exact:true}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.getByRole("link",{name:"Manage club",exact:true})).toHaveCount(1);
    const select=page.getByLabel("Teacher",{exact:true});
    const geometry=await select.evaluate(e=>({radius:parseFloat(getComputedStyle(e).borderTopLeftRadius),width:e.clientWidth,form:e.form.clientWidth}));
    expect(geometry.radius).toBe(10);
    expect(geometry.width).toBeLessThanOrEqual(geometry.form);
  }
  const results=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa","wcag22aa"]).analyze();
  expect(results.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])).toEqual([]);
});

test("teacher can sign out and returning to a private route requires a new login",async ({page,browserName})=>{
  await login(page,dataFor(browserName),"teacher");
  await page.locator("#identity summary").click();
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/app/overview");
  await expect(page).toHaveURL(/\/login\?expired=1$/);
});

async function confirmAction(page, name, container=page) {
  await container.getByRole("button",{name,exact:true}).click();
  const dialog = page.getByRole("dialog");
  await Promise.all([
    page.waitForNavigation({waitUntil:"domcontentloaded"}),
    dialog.getByRole("button",{name,exact:true}).click(),
  ]);
}

test("owner searches aggregate school information and cannot open school records",async ({page,browserName})=>{
  const data=dataFor(browserName);
  await login(page,data,"owner");
  const search=page.getByRole("form",{name:"Search schools"});
  await search.getByLabel("School name").fill(data.school);
  await search.getByRole("button",{name:"Search schools"}).click();
  const school=page.locator(".record").filter({has:page.getByRole("heading",{name:data.school,exact:true})});
  await expect(school).toContainText("1 students");
  await expect(school).toContainText("1 teachers");
  await expect(page.getByRole("link",{name:"Notifications"})).toHaveCount(0);
  await page.goto("/app/activities");
  await expect(page.locator("#page-status")).toContainText("cannot perform");
});

test("admin closes, exports, archives and rolls a club through fresh representative selection",async ({page,browser,browserName,baseURL})=>{
  test.setTimeout(90000);
  const data=dataFor(browserName).lifecycle;
  await login(page,data,"admin");
  await page.setViewportSize({width:390,height:844});
  const bell=page.getByRole("link",{name:"Notifications, 1 unread",exact:true});
  await expect(bell).toHaveCount(1);
  await page.goto("/app/published");
  const activities = new Set();
  for (const size of [20,20,14]) {
    const records = page.getByRole("heading",{name:/^Publication \d+$/});
    await expect(records).toHaveCount(size);
    for (const title of await records.allTextContents()) activities.add(title);
    if (size === 20) await page.getByRole("link",{name:"Next page"}).click();
  }
  expect(activities.size).toBe(54);
  await expect(page.getByText("End of publications.")).toBeVisible();
  await bell.click();
  await expect(page.getByRole("heading",{name:"Completion window ended"})).toBeVisible();
  await page.getByRole("button",{name:"Mark as read",exact:true}).click();
  await expect(page.getByText("0 unread",{exact:true})).toBeVisible();
  await page.locator(".row-link").first().click();
  await expect(page.getByRole("heading",{name:"Pending review monitoring"})).toBeVisible();
  await confirmAction(page,"Confirm closure");
  const download=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download year export"}).click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  await page.getByLabel("I have saved the final export").check();
  await confirmAction(page,"Archive year");
  await page.getByRole("link",{name:"Browse year publications"}).click();
  await expect(page.getByRole("heading",{name:"Historical publications"})).toBeVisible();
  await page.getByRole("link",{name:"Next page"}).click();
  await page.getByRole("link",{name:"Next page"}).click();
  await expect(page.getByText("End of publications.")).toBeVisible();
  await page.goto("/app/years");
  const year=page.getByRole("form",{name:"New academic year"});
  await year.getByLabel("Year name").fill("Next school year");
  await year.getByLabel("Start date").fill("2027-01-01");
  await year.getByLabel("End date").fill("2027-12-31");
  await confirmAction(page,"Create academic year",year);
  const designation=page.getByRole("form",{name:"Designate closure teacher"});
  await designation.getByLabel("Find a teacher by name").fill("Test teacher");
  await expect(designation.getByLabel("Teacher",{exact:true}).locator("option")).toHaveCount(2);
  await designation.getByLabel("Teacher",{exact:true}).selectOption({index:1});
  await confirmAction(page,"Designate teacher",designation);
  await page.locator(".record").filter({has:page.getByRole("heading",{name:"Next school year"})}).getByRole("link",{name:"Manage year"}).click();
  await confirmAction(page,"Carry club forward");
  await expect(page.getByText("Already carried forward.")).toBeVisible();

  const student=await browser.newPage({baseURL});
  await login(student,data,"student");
  await student.goto("/app/applications");
  await confirmAction(student,"Apply to represent club");
  await page.goto("/app/applications");
  await page.getByRole("link",{name:"Review applications"}).click();
  await page.getByLabel("Decision").selectOption("SELECTED");
  await confirmAction(page,"Submit review");
  await student.goto("/app/notifications");
  await student.getByRole("button",{name:"Mark all as read"}).click();
  await expect(student.getByText("0 unread",{exact:true})).toBeVisible();
  await student.locator(".row-link").first().click();
  await student.getByRole("link",{name:"View club"}).click();
  const invite=student.getByRole("form",{name:"Choose teacher"});
  await invite.getByLabel("Find a teacher by name").fill("Test teacher");
  await expect(invite.getByLabel("Teacher",{exact:true}).locator("option")).toHaveCount(2);
  await invite.getByLabel("Teacher",{exact:true}).selectOption({index:1});
  await confirmAction(student,"Invite teacher",invite);
  const teacher=await browser.newPage({baseURL});
  await login(teacher,data,"teacher");
  await teacher.goto("/app/notifications");
  await teacher.locator(".row-link").first().click();
  await teacher.getByLabel("Response",{exact:true}).selectOption("ACCEPT");
  await confirmAction(teacher,"Respond to invitation");
  await page.goto("/app/clubs");
  const pending=page.locator(".record").filter({has:page.getByLabel("Decision")});
  await pending.getByLabel("Decision").selectOption("APPROVED");
  await confirmAction(page,"Submit review",pending);
  const copied=student.url();
  await page.goto(copied);
  const representative=page.locator(".record").filter({has:page.getByRole("heading",{name:"Test teacher"})});
  await confirmAction(page,"End membership",representative);
  await confirmAction(page,"Rejoin representative",representative);
  await teacher.goto("/app/notifications");
  await expect(teacher.getByRole("heading",{name:"Representative membership ended"})).toBeVisible();
  await teacher.close();
  await student.close();
});

test("inbox and publication failures offer retry and keep the mobile layout accessible",async ({page,browserName})=>{
  const data=dataFor(browserName);
  await page.setViewportSize({width:320,height:780});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,data,"student");
  for (const [url,path,title] of [["/notifications","notifications","Inbox"],["/activities/published/page","published","Current publications"]]) {
    const pattern=target=>target.pathname===url;
    await page.route(pattern,route=>route.fulfill({status:503}));
    await page.goto("/app/"+path);
    await expect(page.locator("#page-status")).toContainText("temporarily unavailable");
    await page.unroute(pattern);
    await page.getByRole("button",{name:"Retry loading"}).click();
    await expect(page.getByRole("heading",{name:title,exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    if(path==="notifications") {
      const { default: AxeBuilder }=await import("@axe-core/playwright");
      const result=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa","wcag22aa"]).analyze();
      expect(result.violations.map(v=>v.id)).toEqual([]);
    }
  }
});

test("legal modal preserves registration fields and keyboard focus",async ({page})=>{
  await page.goto("/signup/member");
  await page.getByLabel("School role").selectOption("STUDENT");
  await page.getByLabel("School code").fill("DEMO-SCHOOL");
  await page.getByRole("button",{name:"Continue"}).click();
  await page.getByLabel("Full name").fill("Synthetic Visitor");
  const terms=page.locator("#register").getByRole("link",{name:"Terms of Service"});
  await terms.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(terms).toBeFocused();
  await expect(page.getByLabel("Full name")).toHaveValue("Synthetic Visitor");
  await expect(page.getByRole("checkbox")).not.toBeChecked();
});

test("activity editor autosaves incomplete work and settings require deletion confirmation",async({page,browserName})=>{
  await login(page,dataFor(browserName),"student");
  await page.goto("/app/activities");
  await page.getByRole("link",{name:"+ New activity"}).click();
  await page.getByLabel("Title",{exact:true}).fill("Unfinished field journal");
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await page.reload();
  await expect(page.getByLabel("Title",{exact:true})).toHaveValue("Unfinished field journal");
  await page.locator("#identity summary").click();
  await page.getByRole("link",{name:"Settings"}).click();
  const form=page.getByRole("form",{name:"Confirm account deletion"});
  await form.getByRole("button",{name:"Deactivate account"}).click();
  await expect(form.getByLabel("Confirm your password")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("sign out preserves a dirty activity when autosave fails and the author cancels",async({page,browserName})=>{
  await login(page,dataFor(browserName),"student");
  await page.goto("/app/new-activity");
  const title=page.getByLabel("Title",{exact:true});
  await page.route("**/activity-drafts",route=>route.fulfill({status:503}));
  await title.fill("Field observations before sign out");
  await page.locator("#identity summary").click();
  await page.getByRole("button",{name:"Sign out"}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByRole("button",{name:"Leave without saving"})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(title).toHaveValue("Field observations before sign out");
  await page.unroute("**/activity-drafts");
  await page.getByRole("button",{name:"Save draft",exact:true}).click();
  await expect(page.locator(".save-status")).toHaveText("Saved");
  await page.reload();
  await expect(title).toHaveValue("Field observations before sign out");
});

test("an unknown browser page provides a path back to the workspace",async({page})=>{
  const response=await page.goto("/missing-workspace-page");
  expect(response.status()).toBe(404);
  await expect(page.getByRole("heading",{name:"Page not found"})).toBeVisible();
  await page.getByRole("link",{name:"Open workspace"}).click();
  await expect(page).toHaveURL(/\/login\?expired=1$/);
});
