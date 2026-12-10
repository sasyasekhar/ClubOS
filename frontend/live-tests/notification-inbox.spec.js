import { expect, test } from "@playwright/test";

async function login(page, fixture) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(fixture.student);
  await page.getByLabel("Password").fill(fixture.password);
  await page.getByRole("button",{name:"Log in",exact:true}).click();
  await expect(page.locator("#identity")).toBeVisible();
}

test("opening records and marking unread notifications respects failure, pagination, and persistence",async ({page,browserName})=>{
  const fixture=JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[browserName].inbox;
  await login(page,fixture);
  const bell=page.locator("#workspace-notifications");
  const notices=page.locator(".notification-row");
  const details=url=>/^\/clubs\/[^/]+\/activities\/[^/]+\/revisions\/[^/]+$/.test(url.pathname);
  const acknowledgement=url=>/^\/notifications\/[^/]+\/read$/.test(url.pathname);
  const markAll=url=>url.pathname==="/notifications/read-all";
  const inboxList=url=>url.pathname==="/notifications";
  const changes=page.getByRole("link",{name:/Activity review · changes requested/i});
  await page.goto("/app/notifications");
  await expect(notices).toHaveCount(3);
  await expect(bell).toHaveAccessibleName("Notifications, 3 unread");

  await page.route(details,route=>route.fulfill({status:503}));
  await changes.click();
  await expect(page.getByRole("button",{name:"Retry loading"})).toBeVisible();
  await expect(bell).toHaveAccessibleName("Notifications, 3 unread");
  await page.unroute(details);
  await page.getByRole("button",{name:"Retry loading"}).click();
  await expect(page.getByRole("heading",{name:"Garden habitat map"})).toBeVisible();
  await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
  await expect(page).not.toHaveURL(/notification=/);
  await page.goto("/app/approvals");
  await expect(page.getByRole("heading",{name:"Garden habitat map"})).toBeVisible();

  await page.route(inboxList,async route=>{
    const url=new URL(route.request().url());
    url.searchParams.set("limit","1");
    await route.continue({url:url.href});
  });
  await page.goto("/app/notifications");
  await expect(notices).toHaveCount(1);
  await expect(page.getByRole("button",{name:"Load more"})).toBeVisible();

  const read=notices.getByRole("button",{name:/Mark as read/});
  await page.route(acknowledgement,route=>route.fulfill({status:503}));
  await read.click();
  await expect(page.getByText("ClubOS is temporarily unavailable.")).toBeVisible();
  await expect(notices).toHaveCount(1);
  await expect(bell).toHaveAccessibleName("Notifications, 2 unread");
  await page.unroute(acknowledgement);
  await read.click();
  await expect(notices).toHaveCount(0);
  await expect(bell).toHaveAccessibleName("Notifications, 1 unread");
  await expect(page.getByText("You're all caught up!")).toBeHidden();

  const clear=page.getByRole("button",{name:"Mark all as read"});
  await page.route(markAll,route=>route.fulfill({status:503}));
  await clear.click();
  await expect(bell).toHaveAccessibleName("Notifications, 1 unread");
  await expect(page.getByRole("button",{name:"Load more"})).toBeVisible();
  await page.unroute(markAll);
  await page.emulateMedia({reducedMotion:"reduce"});
  await clear.click();
  await expect(page.getByText("You're all caught up!")).toBeVisible();
  await expect(bell).toHaveAccessibleName("Notifications");
  await page.reload();
  await expect(page.getByText("You're all caught up!")).toBeVisible();
  await page.locator("#identity summary").click();
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page).toHaveURL(/\/login$/);
  await login(page,fixture);
  await page.goto("/app/notifications");
  await expect(page.getByText("You're all caught up!")).toBeVisible();
});
