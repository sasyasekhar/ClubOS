import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const fixture=browser=>JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[browser].teacher_workspace;
const row=(page,scope,title)=>scope.getByRole("article").filter({has:page.getByRole("heading",{name:title,exact:true})});

async function login(page,data, role="teacher") {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(data[role]);
  await page.getByLabel("Password").fill(data.password);
  await page.getByRole("button",{name:"Log in",exact:true}).click();
  await expect(page.locator("#identity")).toBeVisible();
}

async function capture(page,browser,name) {
  const output=browser==="chromium" && process.env.CLUBOS_TEACHER_PREVIEWS;
  if (!output) return;
  await mkdir(output,{recursive:true});
  await page.screenshot({path:join(output,name+".png"),animations:"disabled"});
}

async function confirm(page,dialog,label) {
  await dialog.getByRole("button",{name:label,exact:true}).and(dialog.locator('button[type="submit"]')).click();
  await page.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:label,exact:true}).click();
  await expect(dialog).toBeHidden();
}

test("teacher reviews each submission type and sees their ordered history",async ({page,browserName})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,fixture(browserName));
  await page.goto("/app/activities");
  const pending=page.locator("section").filter({has:page.getByRole("heading",{name:/^Awaiting review/})});
  const history=page.locator("section").filter({has:page.getByRole("heading",{name:"My review history",exact:true})});
  const names=["Overview","Activities","Clubs","Year history"];
  await expect(page.locator("#desktop-destinations a")).toHaveText(names);
  await expect(page.locator("#desktop-destinations [aria-current=page]")).toHaveText("Activities");
  await expect(pending.getByText("3 activities",{exact:true})).toBeVisible();
  await expect(history.getByRole("article")).toHaveCount(10);
  await expect(history.getByRole("article").first()).toContainText("Reviewed by School Admin on your behalf.");
  await capture(page,browserName,"01-teacher-activities");
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator(".mobile-destinations a")).toHaveText(names);
  await capture(page,browserName,"10-mobile-activities");
  await page.setViewportSize({width:820,height:760});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(820);
  await page.setViewportSize({width:1440,height:1000});
  await history.getByRole("button",{name:"Show more",exact:true}).click();
  await expect(history.getByRole("article")).toHaveCount(13);
  await expect(history.getByRole("button",{name:"Show more",exact:true})).toHaveCount(0);
  await history.getByRole("article").first().scrollIntoViewIfNeeded();
  await capture(page,browserName,"06-review-history");

  const start=async title=>{
    const review=row(page,pending,title).getByRole("button",{name:"Review",exact:true});
    await review.press("Enter");
    const dialog=page.getByRole("dialog",{name:title,exact:true});
    await expect(dialog.getByRole("button",{name:"Approve activity"})).toBeVisible();
    await expect(dialog.getByRole("button",{name:"Close",exact:true})).toHaveCount(1);
    return {dialog,review};
  };
  const title="Pond water survey";
  const first=await start(title);
  await expect(first.dialog.getByText("New submission",{exact:true})).toBeVisible();
  await capture(page,browserName,"02-new-submission");
  await page.keyboard.press("Escape");
  await expect(first.review).toBeFocused();
  await start(title);
  await confirm(page,first.dialog,"Approve activity");
  await expect(pending.getByText("2 activities",{exact:true})).toBeVisible();
  await expect(history.getByRole("article").first()).toContainText(title);

  const {dialog:correction}=await start("Garden habitat map");
  await expect(correction.getByText("Resubmitted",{exact:true})).toBeVisible();
  await expect(correction.getByText(/Add a legend/)).toBeVisible();
  await capture(page,browserName,"03-resubmission");
  await correction.getByText("More actions",{exact:true}).press("Enter");
  await expect(correction.getByRole("button",{name:"Request changes"})).toBeVisible();
  await capture(page,browserName,"05-more-actions");
  await correction.getByRole("button",{name:"Request changes"}).click();
  await correction.getByRole("form",{name:"Request changes"}).getByRole("button",{name:"Request changes"}).click();
  await expect(correction.getByLabel("Explanation")).toBeFocused();
  await expect(correction.getByText("Explain what the student needs to change.")).toBeVisible();
  await correction.getByLabel("Explanation").fill("Label the north trail.");
  await confirm(page,correction,"Request changes");
  await expect(pending.getByText("1 activity",{exact:true})).toBeVisible();

  const {dialog:update}=await start("Campus bird count update");
  await expect(update.getByText("Published activity update",{exact:true})).toBeVisible();
  await expect(update.getByRole("button",{name:/field-observations.png/}).locator("img")).toBeVisible();
  await update.getByRole("button",{name:"Currently published version"}).press("Enter");
  await expect(update.getByRole("heading",{name:"Campus bird count",exact:true})).toBeVisible();
  await expect(update.getByRole("button",{name:/published-observations.png/}).locator("img")).toBeVisible();
  await capture(page,browserName,"04-published-update");
  await update.getByText("More actions",{exact:true}).click();
  await update.getByRole("button",{name:"Reject activity"}).click();
  await update.getByRole("form",{name:"Reject activity"}).getByRole("button",{name:"Reject activity"}).click();
  await expect(update.getByText("Explain why you are rejecting this activity.")).toBeVisible();
  await update.getByLabel("Explanation").fill("The new count needs independent verification.");
  await confirm(page,update,"Reject activity");
  await expect(pending.getByText(/No activities are awaiting review/)).toBeVisible();
  await expect(history.getByRole("article").first()).toContainText("Campus bird count update");
  await history.getByRole("article").first().getByRole("button",{name:"View details"}).click();
  await expect(page.getByRole("dialog").getByText("The new count needs independent verification.")).toBeVisible();
});

test("teacher invitation modals accept and decline from the Clubs page",async ({page,browserName})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await login(page,fixture(browserName));
  await page.goto("/app/clubs");
  const school=page.locator("#school-clubs-directory");
  const invitations=page.locator("#teacher-invitations");
  await expect(invitations.getByRole("article")).toHaveCount(2);
  for (const width of [1440,820,390]) {
    await page.setViewportSize({width,height:900});
    const directory=await school.boundingBox(), panel=await invitations.boundingBox();
    expect(panel.x).toBeCloseTo(directory.x,0);
    expect(panel.y).toBeGreaterThanOrEqual(directory.y+directory.height);
    if (width===390) await invitations.scrollIntoViewIfNeeded();
    if (width!==820) await capture(page,browserName,width===390 ? "11-mobile-clubs" : "07-teacher-clubs");
  }
  await page.setViewportSize({width:1440,height:1000});
  await expect(page.getByRole("button",{name:"Register a new club"})).toHaveCount(0);
  for (const [title,choice] of [["Photography Club","Accept"],["Library Club","Decline"]]) {
    await row(page,invitations,title).getByRole("button",{name:"View invitation"}).click();
    const dialog=page.getByRole("dialog",{name:title,exact:true});
    await expect(dialog.getByText(/Students share their work/)).toBeVisible();
    await expect(dialog.getByText(/Avery Patel/)).toBeVisible();
    await expect(dialog.getByRole("button",{name:"Close",exact:true})).toHaveCount(1);
    if (choice==="Accept") await capture(page,browserName,"08-invitation");
    await confirm(page,dialog,choice);
    await expect(row(page,invitations,title)).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/clubs$/);
  }
  await expect(invitations.getByText("No pending invitations. New club invitations will appear here.")).toBeVisible();
  await capture(page,browserName,"09-empty-invitations");
});
