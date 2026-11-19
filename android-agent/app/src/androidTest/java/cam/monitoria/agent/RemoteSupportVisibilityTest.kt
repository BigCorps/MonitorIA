package cam.monitoria.agent

import android.content.Intent
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Regression for SK-210 showing a black MainActivity over AnyDesk.
 * Camera credentials and pairing codes remain password-masked while the
 * owner-authorized setup Activity can be rendered by remote assistance.
 */
@RunWith(AndroidJUnit4::class)
class RemoteSupportVisibilityTest {
    @Test fun setupScreenRemainsVisibleAndSensitiveInputsStayMasked() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = instrumentation.startActivitySync(intent) as MainActivity
        try {
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync {
                assertEquals(
                    "FLAG_SECURE makes AnyDesk render a black application",
                    0,
                    activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE
                )

                val inputs = mutableListOf<EditText>()
                val visibleTexts = mutableListOf<TextView>()
                fun visit(view: View) {
                    if (view is EditText) inputs.add(view)
                    else if (view is TextView) visibleTexts.add(view)
                    if (view is ViewGroup) {
                        for (i in 0 until view.childCount) visit(view.getChildAt(i))
                    }
                }
                visit(activity.findViewById(android.R.id.content))
                assertTrue(
                    "Either the onboarding UI or a safe vault-error message must render",
                    visibleTexts.any { it.text?.toString()?.contains("MonitorIA") == true } ||
                    visibleTexts.any { it.text?.toString()?.contains("Piloto bloqueado") == true }
                )
                for (input in inputs) {
                    val hint = input.hint?.toString().orEmpty()
                    if (hint.contains("Código temporário") || hint.contains("Endereço de conexão privado")) {
                        assertEquals(
                            "Camera credentials and pairing codes must stay password-masked",
                            InputType.TYPE_TEXT_VARIATION_PASSWORD,
                            input.inputType and InputType.TYPE_MASK_VARIATION
                        )
                    }
                }
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
