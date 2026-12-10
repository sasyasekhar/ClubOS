import {expect, test} from "@playwright/test";
import {mkdir} from "node:fs/promises";
import {join} from "node:path";

const fixtures=name=>JSON.parse(process.env.CLUBOS_BROWSER_FIXTURES)[name];
async function openClubs(page,data) {
  await page.goto("/login");
  await page.getByLabel("Username or email").fill(data.student);
  await page.getByLabel("Password").fill(data.password);
  await page.getByRole("button",{name:"Log in",exact:true}).click();
  await expect(page.locator("#identity")).toBeVisible();
  await page.goto("/app/clubs");
  await expect(page.getByRole("heading",{name:"Your school clubs"})).toBeVisible();
}

test("directory shows up to three and adapts to loaded content instead of the count alone",async ({page,browserName})=>{
  const data=fixtures(browserName);
  const previews=browserName==="chromium" && process.env.CLUBOS_ADAPTIVE_PREVIEW_DIR;
  if (previews) await mkdir(previews,{recursive:true});
  const capture=async name=>{if(previews) await page.screenshot({path:join(previews,name+".png"),fullPage:true});};
  const list=page.getByRole("region",{name:"School club results"});
  const cards=page.locator(".club-actions");
  const layout=page.locator(".clubs-overview");
  const show=page.getByRole("button",{name:"Show more clubs"});
  const fewer=page.getByRole("button",{name:"Show fewer clubs"});
  const rows=list.getByRole("article");
  await page.setViewportSize({width:1440,height:1000});
  for (const [fixture,count] of [[data.adaptive_empty,0],[data,1],[data.redesign,3]]) {
    await openClubs(page,fixture);
    await expect(rows).toHaveCount(count);
    await expect(show).toBeHidden();
    await expect(cards.getByRole("button")).toHaveCount(2);
    await expect(layout).not.toHaveClass(/clubs-actions-below/);
  }
  await openClubs(page,data.adaptive_short);
  await expect(list.getByRole("heading",{level:3})).toHaveText(["Art Club","Nature Club",/(Robotics|Workshop) Club/]);
  await show.click();
  await expect(rows).toHaveCount(5);
  await expect(layout).not.toHaveClass(/clubs-actions-below/);
  await capture("short-directory");
  await fewer.click();
  await expect(rows).toHaveCount(3);

  await openClubs(page,data.adaptive_many);
  await show.click();
  await expect(rows).toHaveCount(13);
  await expect(layout).toHaveClass(/clubs-actions-below/);
  await expect.poll(()=>list.evaluate(node=>node.scrollHeight>node.clientHeight)).toBe(true);
  const [left,right]=await cards.getByRole("button").all();
  expect((await left.boundingBox()).y).toBeCloseTo((await right.boundingBox()).y,0);
  await capture("expanded-directory");
  await page.setViewportSize({width:1440,height:670});
  await expect(layout).toHaveClass(/clubs-actions-below/);
  await expect.poll(()=>list.evaluate(node=>node.scrollHeight>node.clientHeight)).toBe(true);
  await page.setViewportSize({width:390,height:780});
  await expect(list).not.toHaveAttribute("tabindex","0");
  await expect.poll(()=>list.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeLessThan(2);
  await page.setViewportSize({width:1440,height:1000});
  await page.getByRole("button",{name:"Load more clubs"}).click();
  await expect(rows).toHaveCount(23);
  const names=await list.getByRole("heading",{level:3}).allTextContents();
  expect(new Set(names).size).toBe(names.length);
  await page.getByText("Find a club",{exact:true}).click();
  await page.getByRole("searchbox",{name:"Club name"}).fill("Workshop Club 22");
  await expect(list.getByRole("heading",{name:"Workshop Club 22"})).toBeVisible();
  await expect(rows).toHaveCount(1);
  for (const width of [768,390]) {
    await page.setViewportSize({width,height:660});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(list).not.toHaveAttribute("tabindex","0");
  }
});

test("Clubs action cards keep registration and representative workflows in accessible dialogs",async ({page,browserName})=>{
  const fixture=fixtures(browserName).adaptive_short;
  await openClubs(page,fixture);
  const represent=page.getByRole("button",{name:"Become a club representative"});
  const register=page.getByRole("button",{name:"Register a new club"});
  const dialog=page.getByRole("dialog");
  await represent.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAccessibleName("Become a club representative");
  const art=dialog.getByRole("article").filter({has:page.getByRole("heading",{name:"Art Club",exact:true})});
  await art.getByRole("button",{name:"Apply to represent club"}).click();
  await page.getByRole("dialog",{name:"Confirm action"}).getByRole("button",{name:"Apply to represent club"}).click();
  await expect(dialog.getByText("Application submitted for Art Club.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(represent).toBeFocused();
  await expect(page).toHaveURL(/\/app\/clubs$/);

  await register.scrollIntoViewIfNeeded();
  const scroll=await page.evaluate(()=>scrollY);
  await register.click();
  const form=dialog.getByRole("form",{name:"Club request"});
  await form.getByLabel("Club name").fill("New Studio");
  await page.keyboard.press("Escape");
  const confirm=page.getByRole("dialog",{name:"Confirm action"});
  await expect(confirm.getByText("Discard the information entered for this club request?")).toBeVisible();
  await confirm.getByRole("button",{name:"Cancel"}).click();
  await expect(form.getByLabel("Club name")).toHaveValue("New Studio");
  await form.getByLabel("Club category").fill("Art");
  await form.getByLabel("Teacher support").selectOption("request");
  await form.getByRole("button",{name:"Request club"}).click();
  await confirm.getByRole("button",{name:"Request club"}).click();
  await expect(dialog.getByText("Club request submitted.")).toBeVisible();
  await expect(dialog.getByRole("link",{name:"View club request"})).toBeVisible();
  await dialog.getByRole("button",{name:"Close",exact:true}).click();
  await expect(register).toBeFocused();
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeCloseTo(scroll,0);
  await expect(page).toHaveURL(/\/app\/clubs$/);
});
