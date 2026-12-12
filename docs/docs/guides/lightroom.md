---
title: Lifer for Lightroom Classic
description: A free Lightroom Classic plugin that identifies species, tags photos with your Lifer species and sends photos to Lifer.
---

# Lifer for Lightroom Classic

The Lifer plugin for Lightroom Classic does three things:

- **Tag selection with a Lifer species** adds the species as a keyword to the photos you selected, plus "lifer", "target" and "needs a better photo" keywords where they apply.
- **Identify species with Lifer** asks Lifer which species is in each photo you selected, and adds the ones you confirm as keywords.
- **Send selection to Lifer** makes full-size JPEG copies of the photos you selected, with your keywords and ratings, and Lifer adds them and works out the species. Your Lightroom photos aren't changed.

The plugin only talks to your own Lifer: the Lifer app on this computer, or your own server. It never contacts anything else. It can see your species list, add photos, ask Lifer to identify photos, and tell Lifer the species you confirmed for photos it already has. It can't change your Lifer library otherwise.

## Install

In the Lifer app on a Mac or Windows computer, click **Install plugin** in **Settings > Integrations > Connected apps**, or at the bottom of **Import > Lightroom Classic catalogue**. Lifer puts the plugin in Lightroom's own plug-in folder, and updates it there when a newer Lifer brings a newer plugin.

Then restart Lightroom Classic. If **Library > Plug-in Extras** doesn't list Lifer, turn it on in **File > Plug-in Manager**.

If Lifer says it can't write to the folder, that folder belongs to another account on your computer. Give your account access to it and try again, or install the plugin by hand:

1. Download `Lifer-Lightroom-Classic-plugin.zip` from the [latest release](https://github.com/Sparklysparkspark/lifer-app/releases/latest) and unzip it. You get a folder called `lifer.lrplugin`.
2. In Lightroom Classic, choose **File > Plug-in Manager**, click **Add**, and pick the `lifer.lrplugin` folder.

Keep that folder where it is. Lightroom loads the plugin from it each time it starts.

## Connect

1. Open Lifer, then in Lightroom choose **Library > Plug-in Extras > Connect to Lifer**.
2. Leave the address as it is for the Lifer app on this computer, and click **Connect**.
3. Lifer shows a window asking if you want to allow the plugin. Check that the code matches the one in Lightroom, then choose **Allow**.

For your own Lifer server, type its address and, in the server's **Settings > Integrations > Connected apps**, under **Connect an app** click **Show code** and type that code into the plugin.

Lightroom keeps the connection in your computer's password store. To disconnect, remove the plugin in Settings > Integrations > Connected apps in Lifer.

## Tag photos with a species

1. Select photos in Lightroom's Library.
2. Choose **Library > Plug-in Extras > Tag selection with a Lifer species**.
3. Type part of the scientific name, pick the species, and click **Tag**.

You can choose how the keywords are filed in **File > Plug-in Manager > Lifer**: in a **Species** list (Species > Ardea herodias), or flat (Ardea herodias). Keywords use the scientific name, which is also what Lifer writes into its own files, so Lifer matches the species again when the photos come back.

| Keyword                  | Added when                                                                       |
| ------------------------ | -------------------------------------------------------------------------------- |
| **lifer**                | You haven't photographed the species yet                                         |
| **target**               | The species is one of your targets                                               |
| **needs a better photo** | You've photographed the species, but your best photo is under 3 stars or unrated |

Tick **Give unrated photos Lifer's best star rating for this species** to also copy that rating onto selected photos that have none.

## Identify species

1. Select photos in Lightroom's Library.
2. Choose **Library > Plug-in Extras > Identify species with Lifer**. If some photos have no location, choose **Where were these taken?** from your downloaded countries, or **Not sure**. Lightroom shows the progress, and you can cancel and still review what's done.
3. Each photo shows Lifer's best match, like **Bald Eagle 92% (new for your life list)**. Pick another from the list, or **Search...** your life list or a scientific name. When Lifer isn't sure it says **Probably a Haliaeetus**, and the photo isn't ticked.
4. Tick **Apply** for the ones you agree with, then click **Apply**.

With more than 50 photos, Lifer offers to apply its confident matches straight away and lists only the rest.

The keywords follow the way you already file species: if you have **Animals > Birds > Herons > Great Blue Heron**, a Great Egret goes beside it; if you use scientific names, new ones do too. With no species keywords yet, they go under **Species** with the common name, and the scientific name as a synonym.

The Lifer app on this computer reads the original file where it is. A server, or a file Lifer can't read, gets a small JPEG Lightroom makes, which Lifer deletes once it has an answer. Lifer only suggests species found where the photo was taken: from its GPS, else Lifer's own place for it, else Lightroom's **Country** and **State / Province** fields, else your answer to **Where were these taken?** A keyword, file name or folder that names one species, like a **Red Fox** folder, puts it first. A photo Lifer already has shows its species first, as **In Lifer: Red Fox**. Nothing is imported. For photos Lifer already has, it takes the species you confirmed, unless you chose a different one in Lifer yourself.

Identifying needs Lifer's species-matching model, downloaded in Lifer's Settings. If you connected the plugin before this command existed, connect again so Lifer can also take the species you confirm.

## Send photos to Lifer

Choose **Library > Plug-in Extras > Send selection to Lifer**. Lightroom prepares the copies and Lifer adds them in the background, so you can carry on working in both apps. This works with the Lifer app on this computer. For a server, use Lifer's own import page.

## Good to know

- Lightroom Classic has no way for a plugin to run after an import, so the plugin runs when you choose it from the menu.
- **Tag selection** adds scientific names only: Lifer's connected-app access covers your own marks and photos, and a species' common name belongs to the catalog. **Identify** uses the names in Lifer's answer.
