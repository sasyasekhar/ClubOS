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

async function checkPersistentHeader(page, route) {
  await page.goto(route);
  await expect(page.locator("#loading")).toBeHidden();
  const header = page.locator("[data-persistent-header]");
  const initial = await header.boundingBox();
  expect(initial.y).toBeCloseTo(0);
  // Some pages have too little content to scroll. Extend just the test's content area.
  await page.locator("main").evaluate(main => {
    if (document.documentElement.scrollHeight < innerHeight + 180) main.style.minHeight = "160vh";
    window.scrollTo(0, 160);
  });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(await header.boundingBox()).toEqual(initial);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
}

test("workspace keeps both navigation layouts fixed and clears bars on focus", async ({page,browserName}) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,dataFor(browserName),"student");
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({width, height:450});
    for (const route of ["/app", "/app/clubs", "/app/approvals", "/app/history", "/app/notifications", "/app/settings"]) {
      await checkPersistentHeader(page, route);
      await expect(page.locator(".workspace-header")).toHaveCSS("background-color", "rgb(255, 249, 238)");
      if (width >= 1024) expect((await page.locator(".side-rail").boundingBox()).y).toBeCloseTo(0);
      else {
        const nav = await page.locator(".mobile-destinations").boundingBox();
        expect(nav.y + nav.height).toBeCloseTo(450);
      }
    }
  }

  // Place a real settings field behind each bar and focus it without browser autoscrolling.
  const field = page.getByLabel("Confirm your password");
  await page.locator("main").evaluate(main => { main.style.paddingBottom = "100vh"; });
  for (const position of ["header", "bottom navigation"]) {
    const placement = await field.evaluate((input, position) => {
      input.blur();
      const navTop = document.querySelector(".mobile-destinations").getBoundingClientRect().top;
      const obscuredTop = position === "header" ? 12 : navTop + 6;
      window.scrollBy(0, input.getBoundingClientRect().top - obscuredTop);
      const topBeforeFocus = input.getBoundingClientRect().top;
      input.focus({preventScroll:true});
      return {topBeforeFocus, obscuredTop};
    }, position);
    expect(Math.abs(placement.topBeforeFocus - placement.obscuredTop)).toBeLessThan(2);
    await expect(field).toBeFocused();
    await expect.poll(() => field.evaluate(input => {
      const bounds = input.getBoundingClientRect();
      const headerBottom = document.querySelector(".workspace-header").getBoundingClientRect().bottom;
      const navTop = document.querySelector(".mobile-destinations").getBoundingClientRect().top;
      return bounds.top >= headerBottom && bounds.bottom <= navTop;
    })).toBe(true);
  }
  await page.locator("#identity summary").click();
  await expect(page.getByRole("button", {name:"Sign out"})).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#workspace-notifications").click();
  await expect(page.getByRole("heading", {name:"Inbox"})).toBeVisible();
});

test("student submits a draft without category or attachments and a teacher publishes it",async ({page,browser,browserName,baseURL})=>{
  const data=dataFor(browserName);
  await login(page,data,"student");
  await page.goto("/app/club?club="+data.club);
  await page.getByRole("link",{name:"Add activity"}).click();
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
  await page.getByRole("link",{name:"Sign up as a student or teacher"}).click();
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
    await page.getByRole("button",{name:"Register a new club",exact:true}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.getByRole("button",{name:"View your clubs",exact:true})).toBeVisible();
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
  await expect(page).not.toHaveURL(/notification=/);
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
  await expect(school).toContainText("1 student");
  await expect(school).toContainText("1 teacher");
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
  await page.locator(".row-link").first().click();
  await expect(page.locator("#workspace-notifications")).toHaveAccessibleName("Notifications");
  await expect(page.getByRole("heading",{name:"Pending review monitoring"})).toBeVisible();
  await confirmAction(page,"Confirm closure");
  await expect(page.getByRole("heading",{name:"closed",exact:true})).toBeVisible();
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
  await designation.getByRole("combobox",{name:"Teacher",exact:true}).fill("Test teacher");
  await designation.getByRole("option",{name:"Test teacher",exact:true}).click();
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
  await student.getByRole("link",{name:/Representative application · selected/i}).click();
  await expect(student).not.toHaveURL(/notification=/);
  await student.getByRole("link",{name:"View club"}).click();
  const invite=student.getByRole("form",{name:"Choose teacher"});
  await invite.getByRole("combobox",{name:"Teacher",exact:true}).fill("Test teacher");
  await invite.getByRole("option",{name:"Test teacher",exact:true}).click();
  await confirmAction(student,"Invite teacher",invite);
  const teacher=await browser.newPage({baseURL});
  await login(teacher,data,"teacher");
  await teacher.goto("/app/notifications");
  await teacher.locator(".row-link").first().click();
  await teacher.getByRole("button",{name:"View invitation"}).click();
  await teacher.getByRole("dialog",{name:"Test Nature Club"}).getByRole("button",{name:"Accept",exact:true}).click();
  await teacher.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Accept",exact:true}).click();
  await expect(teacher.getByText("Invitation accepted",{exact:true})).toBeVisible();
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

for (const path of ["member", "school"]) {
  test(`legal dialogs on ${path} signup preserve form values and keyboard focus`, async ({page}) => {
    await page.setViewportSize({width: 390, height: 360});
    await page.goto("/signup/" + path);
    if (path === "member") {
      await page.getByLabel("School role").selectOption("STUDENT");
      await page.getByLabel("School code").fill("DEMO-SCHOOL");
    } else {
      await page.getByLabel("School name").fill("Synthetic School");
    }
    await page.getByRole("button", {name: "Continue"}).click();
    await page.getByLabel("Full name").fill("Synthetic Visitor");
    await page.getByLabel("Email").fill("visitor@example.invalid");
    const names = path === "school"
      ? ["Terms of Service", "Privacy Policy", "School terms"]
      : ["Terms of Service", "Privacy Policy"];
    for (const name of names) {
      const trigger = page.getByRole("link", {name, exact: true});
      await trigger.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", {name, exact: true});
      const text = dialog.getByRole("region", {name: "Document text"});
      const close = dialog.getByRole("button", {name: "Close", exact: true});
      await expect(text).toContainText("awaiting publication");
      await expect(dialog.getByRole("button")).toHaveCount(1);
      await expect(close).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(text).toBeFocused();
      if (name === "Privacy Policy") {
        await expect(text.getByRole("heading", {name: "Essential session cookie"})).toBeVisible();
        await expect.poll(() => text.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
        await close.click();
      } else await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(page).toHaveURL(new RegExp("/signup/" + path + "$"));
    }
    await expect(page.getByLabel("Full name")).toHaveValue("Synthetic Visitor");
    await expect(page.getByLabel("Email")).toHaveValue("visitor@example.invalid");
    await expect(page.locator("#terms")).not.toBeChecked();
    await page.getByRole("button", {name: "Back"}).click();
    if (path === "member") await expect(page.getByLabel("School code")).toHaveValue("DEMO-SCHOOL");
    else await expect(page.getByLabel("School name")).toHaveValue("Synthetic School");
  });
}

test("signup choices fill the desktop column and remain visible on mobile", async ({page}) => {
  await page.goto("/signup");
  const member = page.getByRole("link", {name: "Sign up as a student or teacher"});
  const school = page.getByRole("link", {name: "Register your school"});
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({width, height: 850});
    await expect(member).toBeInViewport();
    await expect(school).toBeInViewport();
    await expect(page.getByRole("link", {name: "Log in"})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const image = page.locator(".auth-art img");
    if (width === 1440) {
      const art = await image.boundingBox();
      const choices = await page.locator(".auth-content").boundingBox();
      expect(art.width).toBe(416);
      expect(choices.width).toBeGreaterThanOrEqual(art.width);
      expect(choices.x + choices.width).toBeLessThan(art.x);
    } else await expect(image).toBeHidden();
  }
  await page.getByRole("link", {name: "Privacy Policy"}).click();
  await expect(page.getByRole("dialog", {name: "Privacy Policy"})).toBeVisible();
  await page.keyboard.press("Escape");
  await school.click();
  await expect(page).toHaveURL(/\/signup\/school$/);
});

test("student has four primary destinations and contextual activity links", async ({page, browserName}) => {
  await login(page, dataFor(browserName), "student");
  const desktop = page.getByRole("navigation", {name: "Workspace", exact: true});
  const mobile = page.getByRole("navigation", {name: "Mobile workspace"});
  const names = ["Overview", "Clubs", "Approvals", "Year history"];
  await expect(desktop.getByRole("link")).toHaveText(names);
  await expect(desktop.locator("[aria-current]")).toHaveAccessibleName("Overview");
  await expect(page.getByRole("heading", {name: "Clubs you represent"})).toBeVisible();
  await expect(page.getByRole("link", {name: "Manage club"})).toBeVisible();
  await page.getByRole("link", {name: "Explore clubs", exact: true}).click();
  await expect(page.getByRole("heading", {name: "Your school clubs"})).toBeVisible();
  await expect(desktop.locator("[aria-current]")).toHaveAccessibleName("Clubs");
  await page.goBack();
  await page.getByRole("link", {name: "Become a representative", exact: true}).click();
  await expect(page.getByRole("dialog",{name:"Become a club representative"})).toBeVisible();
  await page.goBack();
  await page.getByRole("link", {name: "New activity", exact: true}).click();
  await expect(desktop.locator("[aria-current]")).toHaveAccessibleName("Approvals");
  await page.setViewportSize({width: 390, height: 844});
  await expect(mobile.getByRole("link")).toHaveText(names);
  await mobile.getByRole("link", {name: "Approvals"}).click();
  await expect(page.getByRole("heading", {name: "Yet to be reviewed"})).toBeVisible();
  await expect(mobile.locator("[aria-current]")).toHaveAccessibleName("Approvals");
  await page.getByRole("tab", {name: "Position", exact: true}).click();
  await expect(page.getByRole("heading", {name: "Selected"})).toBeVisible();
  await expect(mobile.locator("[aria-current]")).toHaveAccessibleName("Approvals");
  await mobile.getByRole("link", {name: "Year history"}).click();
  await expect(mobile.locator("[aria-current]")).toHaveAccessibleName("Year history");
  await expect(page.locator("#workspace-notifications")).toBeVisible();
});

test("student with zero clubs can register and club data failures stay visible", async ({page, browserName}) => {
  await login(page, dataFor(browserName).without_membership, "student");
  await expect(page.getByRole("heading", {name: "Needs attention"})).toBeVisible();
  await expect(page.getByText("Your clubs", {exact: true})).toHaveCount(0);
  await expect(page.getByRole("heading", {name: "Clubs you represent"})).toHaveCount(0);
  await expect(page.getByRole("link", {name: "Manage club"})).toHaveCount(0);
  await expect(page.getByRole("link", {name: "New activity", exact: true})).toHaveCount(0);
  await page.getByRole("link", {name: "Register club", exact: true}).click();
  await expect(page.getByRole("form", {name: "Club request"})).toBeVisible();
  await page.route("**/workspace/school-clubs?own_only=true", route => route.fulfill({status:503}));
  await page.goto("/app");
  await expect(page.getByText(/Represented clubs could not be loaded/)).toBeVisible();
  await expect(page.getByRole("heading", {name: "Needs attention"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Retry overview"})).toBeVisible();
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
