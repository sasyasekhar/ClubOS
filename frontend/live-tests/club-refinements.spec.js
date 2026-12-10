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
  await preview(page,browserName,"club-save-feedback");
  await expect(notice).toHaveCount(0,{timeout:5000});
  await page.reload();
  await expect(page.getByRole("heading",{name:"Campus Nature Club",exact:true})).toBeVisible();
  await expect(page.locator(".club-information .club-identity-icon")).toHaveAttribute("data-colour","gold");
});

test("teacher support validates inline, rechecks eligibility and submits assistance without a stale teacher", async ({page,browserName})=>{
  const data=fixture(browserName);
  await login(page,data);
  await page.goto("/app/clubs?view=register");
  const form=page.getByRole("form",{name:"Club request"});
  const mode=form.getByLabel("Teacher support");
  const teacher=form.getByLabel("Teacher",{exact:true});
  await form.getByLabel("Club name",{exact:true}).fill("Campus Photo Club");
  await form.getByLabel("Club category").fill("Photography");
  const submit=form.getByRole("button",{name:"Request club"});
  await expect(teacher.locator("option").nth(1)).toContainText("Morgan Reyes");
  await expect(teacher).toHaveValue("");
  await submit.click();
  await expect(form.getByText("Choose a teacher, or request help from your School Admin.")).toBeVisible();
  await expect(teacher).toBeFocused();
  await mode.selectOption("");
  const teacherId=await teacher.locator("option").nth(1).getAttribute("value");
  await teacher.selectOption(teacherId);
  await expect(mode).toHaveValue("choose");
  await expect(teacher).not.toHaveAttribute("aria-invalid");
  await mode.selectOption("request");
  await expect(teacher).toBeHidden();
  await mode.selectOption("choose");
  await expect(teacher).toHaveValue(teacherId);

  await page.route("**/workspace/teacher-options?teacher_id=*",route=>route.fulfill({json:{items:[],next_cursor:null}}));
  await mode.selectOption("request");
  await mode.selectOption("choose");
  await expect(teacher.locator("option")).toHaveCount(1);
  await expect(teacher).toHaveValue("");
  await mode.selectOption("request");
  await submit.click();
  const confirm=page.getByRole("dialog",{name:"Confirm action"});
  const sent=page.waitForRequest(request=>new URL(request.url()).pathname==="/clubs" && request.method()==="POST");
  await confirm.getByRole("button",{name:"Request club"}).click();
  expect((await sent).postDataJSON()).toMatchObject({teacher_account_id:null,request_teacher:true});
  await expect(page.getByText("Club request submitted.")).toBeVisible();
});
