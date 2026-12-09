import { identityImageEditor, profileImageURL } from "../components/identity-image.js";
import {action, element, field, formFor, request, section} from "../core/workspace-ui.js";

export async function accountSettings() {
  const account=await request("/account/settings");
  const info=section("Account information");
  const list=element("dl",null,"account-details");
  for(const [label,value] of [["Username",account.username],["Email",account.email],["Role",account.role.toLowerCase().replaceAll("_"," ")]]) {
    list.append(element("dt",label),element("dd",value));
  }
  info.append(list);
  const profile=formFor(info,"Profile settings");
  field(profile,"full_name","Display name","text",{value:account.full_name,min:2,max:150});
  action(profile,"Save profile",values=>({url:"/account/profile",method:"PATCH",body:values}));
  if (account.role !== "PLATFORM_OWNER") {
    const photo=section("Profile picture");
    const initials=account.full_name.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join("");
    identityImageEditor(photo,profileImageURL,"Profile picture",element("span",initials,"identity-initials"));
  }
  const password=section("Password");
  const form=formFor(password,"Change password");
  const current=field(form,"current_password","Current password","password",{max:128});
  current.autocomplete="current-password";
  const next=field(form,"new_password","New password","password",{min:12,max:128});
  next.autocomplete="new-password";
  form.append(element("p","Use at least 12 characters. Changing your password signs out your sessions.","small"));
  action(form,"Change password",values=>({url:"/account/password",body:values,next:()=>"/login",
    confirm:"Change your password and sign out of all sessions?"}));
  const privacy=section("Privacy");
  privacy.append(element("p","Your account is associated with your school. Club contributions, reviews and administrative records may be retained under the school’s retention requirements."));
  const deletion=section("Delete account"); deletion.classList.add("danger-zone");
  if(!account.can_deactivate) {
    deletion.append(element("p","Administrative succession must be completed before this account can be deactivated."));
    return;
  }
  deletion.append(element("p","Confirmation immediately deactivates your account, signs you out and ends your current representative assignments. Historical club records remain. Personal-data erasure is pending an approved retention policy, including backup handling."));
  const remove=formFor(deletion,"Confirm account deletion");
  const confirm=field(remove,"password","Confirm your password","password",{max:128}); confirm.autocomplete="current-password";
  field(remove,"confirm","I understand that I will lose access to my account","checkbox");
  action(remove,"Deactivate account",values=>({url:"/account/deletion",body:{password:values.password,confirm:true},
    replay:true,next:()=>"/login?deactivated=1",
    confirm:"Deactivate your account and end current representative assignments? Historical records will be retained pending the erasure policy."}));
  remove.querySelector("button").className="button button--danger";
}
