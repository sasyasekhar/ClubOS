import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const fixture=browser=>JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[browser].club_refinements;

async function login(page,data,role="student") {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(data[role]);
  await page.getByLabel("Password").fill(data.password);
  await page.getByRole("button",{name:"Log in",exact:true}).click();
  await expect(page.locator("#identity")).toBeVisible();
}

async function preview(page,browser,name) {
  const directory=browser==="chromium" && process.env.CLUBOS_REFINEMENTS_PREVIEW_DIR;
  if (!directory) return;
  await mkdir(directory,{recursive:true});
  await page.screenshot({path:join(directory,name+".png")});
}

test("recover a published version, autosave it, and resume the same draft from the club page", async ({page,browser,browserName,baseURL})=>{
  const data=fixture(browserName);
  await login(page,data);
  const club="/app/club?club="+data.club;
  await page.goto(club);
  const drafts=page.getByRole("button",{name:"Drafts · 0 drafts"});
  await expect(drafts).toBeVisible();
  const publication=page.getByRole("article").filter({has:page.getByRole("heading",{name:"Campus bird count",exact:true})});
  await publication.getByRole("button",{name:"View details"}).click();
  const details=page.getByRole("dialog",{name:"Campus bird count"});
  await details.getByRole("button",{name:"Preview previous version"}).click();
  await expect(details.getByRole("heading",{name:"Earlier bird count"})).toBeVisible();
  await preview(page,browserName,"previous-version");
  await details.getByRole("button",{name:"Restore as draft"}).click();
  await page.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Restore as draft"}).click();
  const edit=page.getByRole("dialog",{name:"Edit draft"});
  await expect(edit.getByLabel("Title")).toHaveValue("Earlier bird count");
  await edit.getByLabel("Title").fill("Bird count working draft");
  await expect(edit.getByText("Saved",{exact:true})).toBeVisible();
  await edit.getByRole("button",{name:"Close"}).click();
  await expect(page).toHaveURL(/\/app\/club\?/);
  await expect(publication).toBeVisible();
  const one=page.getByRole("button",{name:"Drafts · 1 draft"});
  await one.click();
  const list=page.getByRole("dialog",{name:"Activity drafts"});
  await expect(list.getByText(/^Last saved /)).toBeVisible();
  await preview(page,browserName,"activity-drafts");
  await list.getByRole("button",{name:"Resume editing Bird count working draft"}).click();
  await expect(edit.getByLabel("Title")).toHaveValue("Bird count working draft");
  await edit.getByRole("button",{name:"Close"}).click();
  await expect(one).toBeFocused();
  await page.reload();
  await expect(one).toBeVisible();
  await expect(publication).toBeVisible();

  const viewer=await browser.newPage({baseURL});
  try {
    await login(viewer,data,"ordinary");
    await viewer.goto(club);
    await expect(viewer.getByRole("heading",{name:"Campus bird count",exact:true})).toBeVisible();
    await expect(viewer.getByRole("button",{name:/Drafts/})).toHaveCount(0);
    await expect(viewer.getByRole("heading",{name:"Bird count working draft"})).toHaveCount(0);
  } finally {await viewer.close();}
});

test("combined editor retains unsaved fields and announces a compact confirmed save", async ({page,browserName})=>{
  const data=fixture(browserName);
  await login(page,data);
  await page.goto("/app/club?club="+data.club);
  const trigger=page.getByRole("button",{name:"Edit club",exact:true});
  await trigger.click();
  const modal=page.getByRole("dialog",{name:"Edit club"});
  const name=modal.getByLabel("Club name", {exact:true});
  await name.fill("Campus Nature Club");
  await modal.getByLabel("Description (optional)").fill("Field notes, campus wildlife, and garden projects.");
  await preview(page,browserName,"edit-club-details");
  await modal.getByRole("tab",{name:"Club details"}).focus();
  await page.keyboard.press("ArrowRight");
  await modal.getByRole("radio",{name:"Antique gold",exact:true}).check();
  await expect(modal.locator(".appearance-preview")).toContainText("Campus Nature Club");
  await page.setViewportSize({width:390,height:844});
  await modal.locator("#edit-club-content").evaluate(node=>{node.scrollTop=0;});
  await preview(page,browserName,"edit-club-appearance-mobile");
  await modal.getByRole("tab",{name:"Club details"}).click();
  await expect(name).toHaveValue("Campus Nature Club");
  await modal.getByRole("button",{name:"Cancel",exact:true}).click();
  const confirm=page.getByRole("dialog",{name:"Confirm action"});
  await confirm.getByRole("button",{name:"Cancel"}).click();
  await expect(confirm).toBeHidden();
  await expect(name).toHaveValue("Campus Nature Club");
  await page.emulateMedia({reducedMotion:"reduce"});
  await modal.getByRole("button",{name:"Save changes"}).click();
  await expect(modal).toBeHidden();
  await expect(page.getByRole("heading",{name:"Campus Nature Club",exact:true})).toBeVisible();
  const feedback=page.locator(".club-success-feedback");
  const notice=feedback.locator(".success-feedback");
  await expect(page.locator("dialog:modal")).toHaveCount(0);
  await expect(feedback.getByRole("status")).toContainText("Changes saved");
  await expect(notice).toHaveCSS("animation-name","none");
  await expect(notice.locator(".success-feedback-contents")).toHaveCSS("background-color","rgb(226, 237, 223)");
  expect(await notice.evaluate(node=>node.offsetWidth < node.closest(".club-information").clientWidth)).toBe(true);
  const noticeBounds=await notice.boundingBox();
  const descriptionBounds=await page.locator(".club-description").boundingBox();
  expect(noticeBounds.y+noticeBounds.height).toBeLessThanOrEqual(descriptionBounds.y);
  for (const width of [390,1280]) {
    await page.setViewportSize({width,height:844});
    const titleGroup=page.locator(".club-title-group");
    const titleBounds=await titleGroup.locator(".contextual-heading").boundingBox();
    const feedbackBounds=await notice.locator(".success-feedback-contents").boundingBox();
    expect(feedbackBounds.x).toBeCloseTo(titleBounds.x,0);
    expect(feedbackBounds.y-titleBounds.y-titleBounds.height).toBeCloseTo(12,0);
  }
  await page.setViewportSize({width:390,height:844});
  await preview(page,browserName,"club-save-feedback");
  await expect(notice).toHaveCount(0,{timeout:5000});
  await page.reload();
  await expect(page.getByRole("heading",{name:"Campus Nature Club",exact:true})).toBeVisible();
  await expect(page.locator(".club-information .club-identity-icon")).toHaveAttribute("data-colour","gold");
});

for (const width of [1440, 390]) {
  test(`teacher support discloses one validated teacher picker at ${width}px`, async ({page,browserName})=>{
    const data=fixture(browserName);
    await page.setViewportSize({width,height:900});
    await login(page,data);
    await page.goto("/app/clubs?view=register");
    const form=page.getByRole("form",{name:"Club request"});
    const mode=form.getByLabel("Teacher support");
    const teacher=form.locator('[role="combobox"]');
    const submit=form.getByRole("button",{name:"Request club"});
    const confirm=page.getByRole("dialog",{name:"Confirm action"});
    await expect(teacher).toBeHidden();
    await expect(mode).toHaveValue("");
    await form.getByLabel("Club name",{exact:true}).fill("Campus Photo Club "+width);
    await form.getByLabel("Club category").fill("Photography");
    await submit.click();
    await expect(form.getByText("Choose how you want to find a teacher.")).toBeVisible();
    await expect(mode).toBeFocused();
    await mode.selectOption("choose");
    await expect(teacher).toBeVisible();
    await submit.click();
    await expect(form.getByText("Please choose a teacher from your school.")).toBeVisible();
    await expect(teacher).toBeFocused();
    await expect(teacher).toHaveAttribute("aria-expanded","true");
    await expect(form.getByRole("option").filter({hasText:"Morgan Reyes"})).toHaveText("Morgan Reyes");
    await expect(teacher).toHaveValue("");
    await preview(page,browserName,"teacher-picker-"+width);
    await teacher.fill("unmatched");
    await expect(form.getByText("No teachers found.")).toBeVisible();
    await teacher.fill("Morgan");
    await expect(form.getByRole("option",{name:"Morgan Reyes",exact:true})).toBeVisible();
    await teacher.press("ArrowDown");
    await teacher.press("Enter");
    await expect(teacher).toHaveValue("Morgan Reyes");
    await expect(teacher).toHaveAttribute("aria-expanded","false");
    await teacher.click();
    await expect(teacher).toHaveAttribute("aria-expanded","true");
    await teacher.press("Escape");
    await expect(teacher).toHaveAttribute("aria-expanded","false");

    const requestTeacher=width===390;
    if (requestTeacher) {
      await mode.selectOption("request");
      await expect(teacher).toBeHidden();
      await mode.selectOption("choose");
      await expect(teacher).toHaveValue("");
      await mode.selectOption("request");
    }
    await expect(form.getByLabel("Club name",{exact:true})).toHaveValue("Campus Photo Club "+width);
    await submit.click();
    const sent=page.waitForRequest(request=>new URL(request.url()).pathname==="/clubs" && request.method()==="POST");
    await confirm.getByRole("button",{name:"Request club"}).click();
    const body=(await sent).postDataJSON();
    expect(body.request_teacher).toBe(requestTeacher);
    if (requestTeacher) expect(body.teacher_account_id).toBeNull();
    else expect(body.teacher_account_id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByText("Club request submitted.")).toBeVisible();
  });
}

test("teacher discovery paginates and ignores stale results", async ({page,browserName})=>{
  await login(page,fixture(browserName));
  await page.goto("/app/clubs?view=register");
  const form=page.getByRole("form",{name:"Club request"});
  const teacher=form.getByRole("combobox",{name:"Teacher",exact:true});
  let release, announce;
  const stale=new Promise(resolve=>{ release=resolve; });
  const started=new Promise(resolve=>{ announce=resolve; });
  await page.route("**/workspace/teacher-options?*", async route=>{
    const params=new URL(route.request().url()).searchParams;
    if (params.get("q")==="Old") {
      announce();
      await stale;
      return route.fulfill({json:{items:[{id:"old",full_name:"Old result"}],next_cursor:null}});
    }
    const next=params.has("after");
    await route.fulfill({json:{
      items:[next ? {id:"two",full_name:"Second teacher"} : {id:"one",full_name:"First teacher"}],
      next_cursor:next ? null : "page-two",
    }});
  });
  await form.getByLabel("Teacher support").selectOption("choose");
  await teacher.fill("Old");
  await started;
  await teacher.fill("New");
  await expect(form.getByRole("option",{name:"First teacher"})).toBeVisible();
  const staleResponse=page.waitForResponse(response=>new URL(response.url()).searchParams.get("q")==="Old");
  release();
  await staleResponse;
  await form.getByRole("button",{name:"More teachers"}).click();
  await expect(form.getByRole("option",{name:"Second teacher"})).toBeVisible();
  await expect(form.getByRole("option",{name:"Old result"})).toHaveCount(0);
  await teacher.press("Enter");
  await expect(teacher).toHaveValue("Second teacher");
});
