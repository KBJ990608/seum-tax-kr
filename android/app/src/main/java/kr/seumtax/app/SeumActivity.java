package kr.seumtax.app;

import android.net.Uri;
import com.google.androidbrowserhelper.trusted.LauncherActivity;

public final class SeumActivity extends LauncherActivity {
    @Override
    protected Uri getLaunchingUrl() {
        Uri home = Uri.parse(getString(R.string.start_url));
        Uri requested = getIntent().getData();
        if (requested != null && home.getScheme().equals(requested.getScheme())
                && home.getEncodedAuthority().equals(requested.getEncodedAuthority())) {
            return requested;
        }
        return home;
    }
}
