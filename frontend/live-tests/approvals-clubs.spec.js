import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const fixture = name => JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[name];

async function login(page, data, account = "student") {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(data[account]);
  await page.getByLabel("Password").fill(data.password);
  await page.getByRole("button", {name:"Log in", exact:true}).click();
  await expect(page.locator("#identity")).toBeVisible();
}
const row = (page, title) => page.getByRole("article").filter({has:page.getByRole("heading", {name:title, exact:true})});
const group = (page, heading) => page.locator(".approval-panel section").filter({has:page.getByRole("heading", {name:heading, exact:true})});

test("redesigned Approvals, Clubs and club page reflow and keep navigation usable", async ({page,browserName}) => {
  const data = fixture(browserName).redesign;
  const previews = browserName === "chromium" && process.env.CLUBOS_PREVIEW_DIR;
  if (previews) await mkdir(previews,{recursive:true});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,data);
  for (const [size,width,height] of [["desktop",1440,1000],["mobile",390,844]]) {
    await page.setViewportSize({width,height});
    for (const [file,route,heading] of [
      ["approvals","/app/approvals","Yet to be reviewed"],
      ["clubs","/app/clubs","Your school clubs"],
      ["club-details","/app/club?club="+data.club,"Nature Club"],
    ]) {
      await page.goto(route);
      await expect(page.getByRole("heading",{name:heading,exact:true})).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (previews) await page.screenshot({path:join(previews,file+"-"+size+".png"),fullPage:size==="mobile"});
      if (file === "club-details") {
        const feed = page.getByRole("region",{name:"Activities"});
        const clubInfo = page.locator(".club-information");
        const before = (await clubInfo.boundingBox()).y;
        if (size === "desktop") {
          await feed.evaluate(node => { node.scrollTop = 300; });
          expect(await feed.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
          expect((await clubInfo.boundingBox()).y).toBeCloseTo(before);
        } else {
          await page.evaluate(() => scrollTo(0,300));
          expect((await clubInfo.boundingBox()).y).toBeLessThan(before);
        }
      }
    }
  }
  await page.goto("/app/approvals");
  const activities = page.getByRole("tab",{name:"Activities"});
  await activities.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab",{name:"Clubs"})).toBeFocused();
  await expect(page.getByRole("heading",{name:"Approved",exact:true})).toBeVisible();
  await page.keyboard.press("End");
  await expect(page.getByRole("tab",{name:"Position"})).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("heading",{name:"Selected",exact:true})).toBeVisible();
  await page.keyboard.press("Home");
  const trigger = row(page,"Pond water survey").getByRole("button",{name:"View more"});
  await trigger.click();
  const modal = page.getByRole("dialog");
  await expect(modal.getByText(/record water temperature/)).toBeVisible();
  await expect(modal.getByRole("button",{name:"Close"})).toHaveCount(1);
  const axe = await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa","wcag22aa"]).analyze();
  expect(axe.violations.map(result => result.id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(group(page,"Yet to be reviewed").getByRole("button",{name:"Mark as read"})).toHaveCount(0);
});

test("represented-club picker handles zero, one and several clubs", async ({page,browserName}) => {
  const data = fixture(browserName);
  const openClubs = async (account, fixtures) => {
    await login(page,fixtures,account);
    await page.goto("/app/clubs");
    await page.getByRole("button",{name:"View your clubs"}).click();
  };
  await openClubs("ordinary",data.redesign);
  const modal = page.getByRole("dialog",{name:"Your clubs"});
  await expect(modal.getByText("You do not currently represent any clubs.")).toBeVisible();
  await expect(modal.getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("link",{name:"View Nature Club"}).click();
  await expect(page.getByRole("heading",{name:"Campus bird count"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Pond water survey"})).toHaveCount(0);
  await expect(page.getByRole("link",{name:"Add activity"})).toHaveCount(0);

  await openClubs("student",data);
  await expect(page).toHaveURL(new RegExp("/app/club\\?club="+data.club));
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await openClubs("student",data.redesign);
  await expect(modal.getByRole("link",{name:/^View /})).toHaveCount(2);
  await modal.getByRole("link",{name:"View Robotics Club"}).click();
  await expect(page).toHaveURL(new RegExp("/app/club\\?club="+data.redesign.second_club));
});

test("approval acknowledgement and correction submission preserve decision history", async ({page,browser,browserName,baseURL}) => {
  const data = fixture(browserName).redesign;
  const correction = "Garden habitat map";
  await login(page,data);
  await page.goto("/app/approvals");
  const rejected = row(page,"After-hours wildlife walk");
  await rejected.getByRole("button",{name:"View more"}).click();
  await expect(page.getByRole("dialog").getByText("Campus access ends before the proposed start time.")).toBeVisible();
  await page.keyboard.press("Escape");
  await rejected.getByRole("button",{name:"Mark as read"}).click();
  await expect(rejected).toHaveCount(0);
  await row(page,"Campus bird count").getByRole("button",{name:"Mark as read"}).click();
  await page.reload();
  await expect(page.getByRole("heading",{name:"Rejected",exact:true})).toBeVisible();
  await expect(rejected).toHaveCount(0);
  await expect(row(page,"Campus bird count")).toHaveCount(0);
  await page.locator("#identity summary").click();
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page).toHaveURL(/\/login$/);
  await login(page,data);
  await page.goto("/app/club?club="+data.club);
  await expect(row(page,"Campus bird count")).toBeVisible();
  await expect(rejected).toHaveCount(0);
  await page.goto("/app/approvals");
  await expect(rejected).toHaveCount(0);
  await expect(row(page,"Campus bird count")).toHaveCount(0);

  const item = row(page,correction);
  const edit = item.getByRole("button",{name:"Make changes"});
  const modal = page.getByRole("dialog",{name:"Make changes"});
  await edit.click();
  await expect(modal.getByText(/Add a legend/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await edit.click();
  const description = modal.getByLabel("Description");
  await description.fill("Survey teams can access the south beds. The legend marks each habitat.");
  await expect(modal.locator(".save-status")).toHaveText("Saved");
  await modal.getByRole("button",{name:"Save draft"}).click();
  await modal.getByRole("button",{name:"Close"}).click();
  await expect(item).toBeVisible();
  await page.reload();
  await edit.click();
  await expect(description).toHaveValue(/south beds/);

  await page.route("**/revisions/*/submit", route => route.abort("failed"));
  async function resubmit() {
    await modal.getByRole("button",{name:"Resubmit activity"}).click();
    await page.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Resubmit activity"}).click();
  }
  await resubmit();
  await expect(modal.getByText(/Submission failed/)).toBeVisible();
  await modal.getByRole("button",{name:"Close"}).click();
  await expect(item).toBeVisible();
  await page.unroute("**/revisions/*/submit");
  await edit.click();
  await resubmit();
  await expect(group(page,"Yet to be reviewed").getByRole("heading",{name:correction})).toBeVisible();
  await expect(group(page,"Needs changes").getByRole("heading",{name:correction})).toHaveCount(0);

  const teacher = await browser.newPage({baseURL});
  await login(teacher,data,"teacher");
  await teacher.goto("/app/club?club="+data.club);
  await teacher.getByRole("button",{name:"Review activities"}).click();
  await expect(teacher.getByRole("button",{name:"Review",exact:true}).first()).toBeFocused();
  const activity = row(teacher,correction);
  await expect(activity.getByText("Awaiting approval · Unpublished")).toBeVisible();
  await activity.getByRole("button",{name:"Review",exact:true}).click();
  const review = teacher.getByRole("dialog",{name:correction});
  await review.getByText("More actions", {exact:true}).click();
  await review.getByRole("button",{name:"Request changes"}).click();
  await review.getByRole("form",{name:"Request changes"}).getByRole("button",{name:"Request changes"}).click();
  await expect(review.getByText("Explain what the student needs to change.")).toBeVisible();
  await review.getByLabel("Explanation").fill("Include the north beds as well.");
  await review.getByRole("form",{name:"Request changes"}).getByRole("button",{name:"Request changes"}).click();
  await teacher.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Request changes"}).click();
  await expect(activity).toHaveCount(0);

  const survey = row(teacher,"Pond water survey");
  await survey.getByRole("button",{name:"Review",exact:true}).click();
  await teacher.getByRole("dialog",{name:"Pond water survey"}).getByRole("button",{name:"Approve activity"}).click();
  await teacher.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Approve activity"}).click();
  await expect(survey.getByText("Awaiting approval · Unpublished")).toHaveCount(0);
  await expect(survey).toBeVisible();
  await page.reload();
  await expect(group(page,"Needs changes").getByRole("heading",{name:correction})).toBeVisible();
  await edit.click();
  await expect(modal.getByText("Include the north beds as well.")).toBeVisible();
  await teacher.close();
});

test("club pencil controls use authorized revision workflows", async ({page,browserName}) => {
  const data = fixture(browserName).redesign;
  await login(page,data);
  await page.goto("/app/club?club="+data.club);
  await expect(page.getByRole("button",{name:"Edit club details"})).toHaveCount(0);
  await expect(row(page,"Garden habitat map").getByRole("button",{name:"Edit activity"})).toBeVisible();
  const pending = page.getByText("Awaiting approval · Unpublished").first().locator("xpath=ancestor::article");
  await expect(pending.getByRole("button",{name:"Edit activity"})).toHaveCount(0);
  const publication = row(page,"Community compost workshop").filter({hasNot:page.getByText("draft",{exact:true})});
  const pencil = publication.getByRole("button",{name:"Edit activity"});
  await pencil.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading",{name:"Prepare a replacement"})).toBeVisible();
  await page.getByRole("button",{name:"Create replacement draft"}).click();
  await expect(page.getByRole("form",{name:"Edit draft"})).toBeVisible();
  await expect(page).toHaveURL(/\/app\/club\?/);
  await page.getByRole("dialog",{name:"Edit draft"}).getByRole("button",{name:"Close"}).click();
  await page.reload();
  await publication.getByRole("button",{name:"Edit activity"}).click();
  await expect(page.getByRole("dialog",{name:"Edit draft"}).getByLabel("Title")).toHaveValue("Community compost workshop");
});

test("club appearance picker previews, cancels and saves with keyboard controls", async ({page,browserName}) => {
  const data = fixture(browserName).redesign;
  const previews = browserName==="chromium" && process.env.CLUBOS_PREVIEW_DIR;
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,data);
  await page.goto("/app/clubs?view=register");
  const registration = page.getByRole("form",{name:"Club request"});
  await registration.getByLabel("Club name").fill("Studio Club");
  await registration.getByRole("button",{name:"Customize club appearance"}).click();
  const picker = page.getByRole("dialog",{name:"Customize club appearance"});
  await expect(picker.getByText("Studio Club")).toBeVisible();
  await picker.getByRole("radio",{name:"Terracotta",exact:true}).check();
  await picker.getByRole("radio",{name:"palette",exact:true}).check();
  await expect(picker.locator(".appearance-preview .club-identity-icon")).toHaveAttribute("data-colour","terracotta");
  await picker.getByRole("button",{name:"Save appearance"}).click();
  await expect(registration.locator(".club-identity-icon")).toHaveAttribute("data-colour","terracotta");
  if (previews) await page.screenshot({path:join(previews,"registration-appearance.png"),fullPage:true});

  await page.goto("/app/club?club="+data.club);
  const trigger=page.getByRole("button",{name:"Edit club",exact:true});
  const edit=page.getByRole("dialog",{name:"Edit club"});
  await trigger.click();
  await page.keyboard.press("ArrowRight");
  await expect(edit.getByRole("tab",{name:"Club icon & logo"})).toHaveAttribute("aria-selected","true");
  await expect(edit.getByRole("radio",{name:"leaf",exact:true})).toBeChecked();
  await expect(edit.getByRole("button",{name:"Cancel",exact:true})).toHaveCount(1);
  await edit.getByRole("radio",{name:"Forest green",exact:true}).focus();
  await page.keyboard.press("Space");
  await expect(edit.locator(".appearance-preview .club-identity-icon")).toHaveAttribute("data-colour","forest");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Discard changes"}).click();
  await expect(trigger).toBeFocused();
  await expect(page.locator(".club-information .club-identity-icon")).toHaveAttribute("data-colour","olive");

  await trigger.click();
  await edit.getByRole("tab",{name:"Club icon & logo"}).click();
  await edit.getByRole("radio",{name:"Antique gold",exact:true}).check();
  await edit.getByRole("radio",{name:"telescope",exact:true}).check();
  if (previews) await page.screenshot({path:join(previews,"appearance-picker-desktop.png")});
  await page.setViewportSize({width:390,height:844});
  expect(await edit.evaluate(node=>node.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await edit.evaluate(node=>getComputedStyle(node).animationName)).toBe("none");
  if (previews) await page.screenshot({path:join(previews,"appearance-picker-mobile.png")});
  await edit.getByRole("button",{name:"Save changes"}).click();
  await expect(page.locator(".success-feedback")).toHaveText("✓Changes saved");
  await page.locator("#identity summary").click();
  await page.getByRole("button",{name:"Sign out"}).click();
  await expect(page).toHaveURL(/\/login$/);
  await login(page,data);
  await page.goto("/app/clubs");
  await expect(row(page,"Nature Club").locator(".club-identity-icon")).toHaveAttribute("data-colour","gold");
});

test("club directory ignores stale search results", async ({page,browserName}) => {
  await login(page,fixture(browserName).redesign);
  await page.goto("/app/clubs?q=");
  const search=page.getByRole("searchbox",{name:"Club name"});
  await expect(search).toBeVisible();
  let release;
  const gate = new Promise(resolve=>{release=resolve;});
  const artSearch=url=>url.pathname==="/workspace/school-clubs" && url.searchParams.get("q")==="Art";
  await page.route(artSearch,async route=>{
    await gate;
    await route.fulfill({json:{items:[{id:"old",name:"Outdated match"}],next_cursor:null}}).catch(()=>{});
  });
  const started=page.waitForRequest(req=>artSearch(new URL(req.url())));
  await search.fill("Art");
  await started;
  await search.fill("Robotics");
  await expect(row(page,"Robotics Club")).toBeVisible();
  release();
  await expect(row(page,"Outdated match")).toHaveCount(0);
});

test("recent activities badge uses the API total and hides unavailable counts", async ({page,browserName}) => {
  await login(page,fixture(browserName).redesign);
  const routePattern = "**/workspace/club-activity";
  const heading = page.locator("h2").filter({hasText:"Your recent activities"});
  const badge = heading.locator(".activity-count");

  await page.goto("/app/clubs");
  await expect(badge).toHaveText("7 activities");
  await expect(heading.locator("..").getByRole("article")).toHaveCount(3);
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:844});
    const rightInset = await badge.evaluate(node=>node.parentElement.getBoundingClientRect().right - node.getBoundingClientRect().right);
    expect(Math.abs(rightInset)).toBeLessThan(2);
  }

  let payload;
  await page.route(routePattern,route=>route.fulfill({json:{own:[],other:[],...payload}}));
  for (const [value,label] of [[1,"1 activity"],[3,"3 activities"],[0,"0 activities"],
    [undefined,null],[null,null],["NaN",null],[{},null],[-1,null]]) {
    payload = value === undefined ? {} : {own_count:value};
    await page.reload();
    await expect(heading).toBeVisible();
    if (label) await expect(badge).toHaveText(label);
    else {
      await expect(badge).toHaveCount(0);
      await expect(heading).toHaveText("Your recent activities");
    }
  }
});

test("notifications hide a malformed unread count", async ({page,browserName}) => {
  await login(page,fixture(browserName));
  await page.route("**/notifications/unread-count",route=>route.fulfill({json:{unread_count:{}}}));
  await page.goto("/app/notifications");
  await expect(page.getByRole("heading",{name:"Inbox",exact:true})).toBeVisible();
  await expect(page.locator(".unread-count")).toHaveCount(0);
  await expect(page.getByText("[object Object] unread",{exact:true})).toHaveCount(0);
});
