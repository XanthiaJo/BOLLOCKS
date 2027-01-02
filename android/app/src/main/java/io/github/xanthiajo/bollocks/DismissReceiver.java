package io.github.xanthiajo.bollocks;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONObject;

/**
 * A room child's swipe-away — records the room as acknowledged at its
 * last-polled count in badge_ack. The job suppresses reposts while the
 * count sits at or under it; new messages push the count past it and the
 * room notifies again.
 */
public class DismissReceiver extends BroadcastReceiver {

    static final String EXTRA_ROOM = "room";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        int roomId = intent.getIntExtra(EXTRA_ROOM, 0);
        if (roomId <= 0) return;
        SharedPreferences p = ctx.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        try {
            JSONObject last = new JSONObject(p.getString(MainActivity.KEY_LAST, "{}"));
            JSONObject ack = new JSONObject(p.getString(MainActivity.KEY_ACK, "{}"));
            ack.put(String.valueOf(roomId), last.optInt(String.valueOf(roomId)));
            p.edit().putString(MainActivity.KEY_ACK, ack.toString()).apply();
        } catch (Exception ignored) { /* corrupt pref — next poll rewrites */ }
    }
}
